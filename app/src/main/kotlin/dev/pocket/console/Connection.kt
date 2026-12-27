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

/** Network reads and serialized writes run independently so a stalled host cannot block the UI. */
internal class Connection(
    val host: Host, private val vault: Vault, login: SshAuth.Interaction,
    private val emit: (JSONObject) -> Unit
) : AutoCloseable {
    private val transport = SshTransport(host, SshAuth(host, vault, login))
    private val writer = Executors.newSingleThreadExecutor()
    private val timer = Executors.newSingleThreadScheduledExecutor()
    private val closed = AtomicBoolean()
    private val tabs = ConcurrentHashMap.newKeySet<String>()
    private val refreshScheduled = AtomicBoolean()
    private lateinit var core: CoreClient
    @Volatile private var ready = false
    private var signedIn = false

    fun run() {
        try {
            transport.login(vault.privateKey(host))
            signedIn = true
            if (closed.get()) return
            emit(json("type" to "phase", "message" to "正在连接 Herdr Core…"))
            timer.schedule({
                if (!ready) fail("Herdr Core 握手超时，请检查远端 hc 的安装路径")
            }, 20, TimeUnit.SECONDS)
            core = transport.openCore(::receive)
            val version = core.handshake()
            core.subscribe()
            ready = true
            emit(json("type" to "connected", "version" to version))
            timer.scheduleWithFixedDelay({
                if (core.requestExpired()) fail("Herdr Core 响应超时，请重新连接")
            }, 10, 10, TimeUnit.SECONDS)
            while (!closed.get()) core.readFrame()
        } catch (_: CancellationException) {
            fail("")
        } catch (e: Exception) {
            fail(explain(e))
        } catch (_: LinkageError) {
            fail("当前设备无法加载 SSH 算法")
        }
    }

    private fun receive(result: JSONObject) {
        if (closed.get()) return
        val tab = result.text("tab")
        when (result.text("type")) {
            "changed" -> {
                if (refreshScheduled.compareAndSet(false, true)) {
                    timer.schedule({
                        refreshScheduled.set(false)
                        command(json("op" to "refresh"))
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
                    emit(json("type" to "error", "message" to "输入格式有误，请重试"))
                } catch (_: Exception) {
                    fail("SSH 写入失败，请重新连接")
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
            "refresh" -> core.refresh()
            "create" -> core.create(data.text("name"), data.text("cwd"), data.text("line"))
            "attach" -> if (tab.isNotEmpty() && tabs.add(tab)) {
                core.attach(tab, data.text("address"), cells("cols"), cells("rows"))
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
        val cause = e.cause ?: e
        val message = e.message.orEmpty()
        return when {
            e is JSchChangedHostKeyException ->
                "主机指纹已变化，连接已停止。请向管理员核实后，在主机设置中移除旧指纹。"
            cause is SocketTimeoutException -> "连接或登录已超时，请重试"
            cause is ConnectException || cause is NoRouteToHostException -> "无法连接 SSH，请检查地址、端口与网络"
            cause is UnknownHostException -> "找不到这台主机，请检查域名或 VPN"
            ready -> "SSH 连接已断开。重新连接即可查看远端会话。"
            signedIn && transport.exitCode == 127 -> "SSH 已登录，服务器上找不到 hc。请在高级设置中指定 Herdr Core 路径。"
            signedIn -> "SSH 已登录，Herdr Core 未响应。请检查远端 hc connect 和会话名。"
            "Auth fail" in message || "Too many authentication" in message -> "SSH 验证失败，请检查用户名、私钥或验证码"
            "privatekey" in message || "passphrase" in message -> "无法读取私钥，请检查文件和口令"
            "Algorithm negotiation" in message -> "与服务器没有兼容的 SSH 算法"
            e is IllegalStateException || e is IllegalArgumentException -> message.ifEmpty { "连接设置有误" }
            else -> "SSH 连接未完成，请检查主机设置后重试"
        }
    }

    private fun fail(message: String) {
        if (closed.compareAndSet(false, true)) {
            emit(json("type" to "disconnected", "message" to message))
            cleanup()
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
