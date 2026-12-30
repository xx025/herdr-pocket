package dev.pocket.console

import com.jcraft.jsch.JSchChangedHostKeyException
import org.json.JSONObject
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Base64
import java.util.concurrent.CancellationException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** Network reads and serialized writes run independently so a stalled host cannot block the UI. */
internal class Connection(
    val host: Host, private val vault: Vault, login: SshAuth.Interaction,
    private val autoAttempt: Boolean = false,
    private val emit: (JSONObject) -> Unit,
    private val emitTerminalData: (String, ByteArray) -> Unit
) : AutoCloseable {
    private val activeChallenge = AtomicReference<Challenge?>()
    private val interactiveAuthUsed = AtomicBoolean(false)
    private val interaction = object : SshAuth.Interaction by login {
        override fun request(challenge: Challenge): Array<String>? {
            if (autoAttempt) {
                // Keep unattended attempts out of the modal login flow. Trust is always explicit.
                interactiveAuthUsed.set(true)
                fail(if (challenge.kind == Challenge.Kind.HOST_KEY) "autoHostKeyRequired" else "authInterrupted")
                return null
            }
            if (challenge.kind != Challenge.Kind.HOST_KEY) {
                interactiveAuthUsed.set(true)
            }
            // A host-key prompt can still be inside strict key exchange. Only send
            // transport messages while JSch is waiting for user authentication.
            val heartbeat = if (challenge.kind == Challenge.Kind.HOST_KEY) null else {
                val interval = SshTransport.KEEP_ALIVE_MS.toLong()
                timer.scheduleWithFixedDelay({ keepLoginAlive(challenge) }, interval, interval, TimeUnit.MILLISECONDS)
            }
            activeChallenge.set(challenge)
            val answers: Array<String>?
            val completed: Boolean
            try {
                answers = login.request(challenge)
                if (answers != null) checkLogin()
            } finally {
                // An in-flight heartbeat may finish after cancellation or during the next prompt.
                completed = activeChallenge.compareAndSet(challenge, null)
                heartbeat?.cancel(false)
            }
            return if (completed && !closed.get()) answers else null
        }
    }
    private val transport = SshTransport(host, SshAuth(host, vault, interaction), autoAttempt) {
        emit(json("type" to "authenticating"))
    }
    private val writer = Executors.newSingleThreadExecutor()
    private val timer = Executors.newSingleThreadScheduledExecutor()
    private val closed = AtomicBoolean()
    private val tabs = ConcurrentHashMap.newKeySet<String>()
    private val refreshScheduled = AtomicBoolean()
    private val layoutChanged = AtomicBoolean()
    private lateinit var core: CoreClient
    @Volatile private var ready = false
    private var signedIn = false

    fun checkLogin() {
        val challenge = activeChallenge.get() ?: return
        if (!closed.get() && transport.disconnected()) interruptLogin(challenge)
    }

    private fun keepLoginAlive(challenge: Challenge) {
        if (activeChallenge.get() !== challenge || closed.get()) return
        try {
            transport.keepLoginAlive()
        } catch (_: Exception) {
            interruptLogin(challenge)
        }
    }

    private fun interruptLogin(challenge: Challenge) {
        if (activeChallenge.compareAndSet(challenge, null)) fail("authInterrupted")
    }

    fun run() {
        try {
            if (closed.get()) return
            // Bound DNS, TCP and the entire handshake together, even if reads keep trickling in.
            val deadline = if (autoAttempt) timer.schedule({
                fail("loginTimeout")
            }, SshTransport.AUTO_LOGIN_MS.toLong(), TimeUnit.MILLISECONDS) else null
            try {
                transport.login(vault.privateKey(host))
            } finally {
                deadline?.cancel(false)
            }
            signedIn = true
            if (closed.get()) return
            emit(json("type" to "phase", "reason" to "connectingCore", "auto" to autoAttempt))
            timer.schedule({
                if (!ready) fail("coreHandshakeTimeout")
            }, 20, TimeUnit.SECONDS)
            core = transport.openCore(::receive, ::receiveTerminalData)
            val version = core.handshake()
            core.subscribe()
            ready = true
            val nonInteractiveKey = host.mode == "key" && !interactiveAuthUsed.get()
            emit(json("type" to "connected", "version" to version, "canPin" to core.canPin,
                "canClose" to core.canClose, "nonInteractiveKey" to nonInteractiveKey))
            timer.scheduleWithFixedDelay({
                if (core.requestExpired()) fail("coreTimeout")
            }, 10, 10, TimeUnit.SECONDS)
            while (!closed.get()) core.readFrame()
        } catch (_: CancellationException) {
            fail("")
        } catch (e: Exception) {
            fail(explain(e))
        } catch (_: LinkageError) {
            fail("sshUnavailable")
        }
    }

    fun mediaBindingIsLive(binding: MediaBinding): Boolean =
        ready && !closed.get() && transport.mediaSessionAlive() && core.mediaBindingIsLive(binding)

    fun readMedia(image: TerminalMediaTarget.Image, cancel: MediaCancellation): ByteArray =
        transport.readMedia(image, cancel)

    private fun receiveTerminalData(tab: String, bytes: ByteArray) {
        if (!closed.get() && tab in tabs) emitTerminalData(tab, bytes)
    }

    private fun receive(result: JSONObject) {
        if (closed.get()) return
        val tab = result.text("tab")
        when (result.text("type")) {
            "changed" -> {
                if (result.optBoolean("layout")) layoutChanged.set(true)
                if (refreshScheduled.compareAndSet(false, true)) {
                    timer.schedule({
                        refreshScheduled.set(false)
                        command(json("op" to "refresh", "layout" to layoutChanged.getAndSet(false)))
                    }, 250, TimeUnit.MILLISECONDS)
                }
                return
            }
            // If a tab closed before the attach reply, release its newly assigned channel.
            "attached" -> if (tab !in tabs) {
                command(json("op" to "detach", "tab" to tab))
                return
            }
            "ended", "error" -> tabs.remove(tab)
        }
        emit(result)
    }

    fun command(data: JSONObject) {
        if (closed.get() || !ready) return
        try {
            writer.execute {
                if (closed.get()) return@execute
                try {
                    dispatch(data)
                } catch (_: IllegalArgumentException) {
                    emit(json("type" to "error", "reason" to "invalidInput"))
                } catch (_: Exception) {
                    fail("sshWriteFailed")
                }
            }
        } catch (_: RejectedExecutionException) {
            // This connection closed while the UI event was being queued.
        }
    }

    private fun dispatch(data: JSONObject) {
        val tab = data.text("tab")
        fun cells(field: String) = data.optInt(field, 1).coerceIn(1, 1000)
        when (data.text("op")) {
            "refresh" -> core.refresh(data.optBoolean("layout", true))
            "create" -> core.create(data)
            "renameWorkspace" -> core.renameWorkspace(data)
            "renameTab" -> core.renameTab(data)
            "moveTab" -> core.moveTab(data)
            "prepareClose" -> core.prepareClose(data)
            "confirmClose" -> core.confirmClose(data)
            "cancelClose" -> core.cancelClose(data)
            "toggleAgentPin" -> core.pin(data.text("address"), data.optBoolean("pinned"))
            "checkTerminal" -> core.checkTerminal(tab, data.text("address"), data.text("request"),
                data.optBoolean("afterExit"))
            "attach" -> if (tab.isNotEmpty() && tabs.add(tab)) {
                core.attach(tab, data.text("address"), cells("cols"), cells("rows"), data.optBoolean("dark", true),
                    data.optLong("createdMs"), data.mediaInteger("generation"), data.optBoolean("resume"))
            }
            "detach" -> {
                tabs.remove(tab)
                core.detach(tab)
            }
            "input" -> core.input(tab, Base64.getDecoder().decode(data.text("base64")))
            "credit" -> core.acknowledge(tab, data.optInt("bytes", 0))
            "resize" -> core.resize(tab, cells("cols"), cells("rows"))
            "focus" -> core.focus(tab, data.optBoolean("active"))
        }
    }

    private fun explain(e: Exception): String {
        val reason = explainConnectionFailure(e, autoAttempt && !interactiveAuthUsed.get(), signedIn, ready, transport.exitCode)
        // Password and keyboard-interactive profiles have no credentials for an unattended login.
        return if (autoAttempt && host.mode != "key" && reason == "authFailed") "authInterrupted" else reason
    }

    val isClosed get() = closed.get()

    private fun fail(reason: String) {
        if (closed.compareAndSet(false, true)) {
            try {
                cleanup()
            } finally {
                emit(json("type" to "disconnected", "reason" to reason))
            }
        }
    }

    private fun cleanup() {
        ready = false
        timer.shutdownNow()
        writer.shutdownNow()
        transport.close()
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) cleanup()
    }
}

internal fun explainConnectionFailure(
    error: Exception, unattended: Boolean, signedIn: Boolean, ready: Boolean, exitCode: Int
): String {
    val causes = generateSequence<Throwable>(error) { it.cause }.take(8).toList()
    val local = causes.filterIsInstance<UserError>().firstOrNull()
    val messages = causes.map { it.message.orEmpty() }
    return when {
        causes.any { it is JSchChangedHostKeyException } -> "hostKeyChanged"
        local != null -> local.key
        ready -> "sshDisconnected"
        signedIn && exitCode == 127 -> "coreNotFound"
        !signedIn && messages.any { "Auth fail" in it || "Too many authentication" in it } -> "authFailed"
        !signedIn && messages.any { "privatekey" in it || "passphrase" in it } -> "invalidPrivateKey"
        !signedIn && messages.any { "Algorithm negotiation" in it } -> "sshIncompatible"
        causes.any { it is SocketTimeoutException } -> "loginTimeout"
        causes.any { it is ConnectException || it is NoRouteToHostException } -> "sshUnreachable"
        causes.any { it is UnknownHostException } -> "unknownHost"
        signedIn -> "coreUnavailable"
        causes.any { it is java.net.SocketException || it is java.io.EOFException } ->
            if (unattended) "sshUnreachable" else "authInterrupted"
        unattended && messages.any { it == "connection is closed by foreign host" || it == "End of IO Stream Read" } ->
            "sshUnreachable"
        else -> "connectionFailed"
    }
}
