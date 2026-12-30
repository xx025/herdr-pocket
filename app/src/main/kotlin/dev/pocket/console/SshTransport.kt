package dev.pocket.console

import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.ChannelSubsystem
import com.jcraft.jsch.JSch
import com.jcraft.jsch.SocketFactory
import org.json.JSONObject
import java.io.Closeable
import java.io.IOException
import java.io.UncheckedIOException
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean

/** One SSH login per profile. Herdr multiplexes all terminal streams on a single exec channel. */
internal class SshTransport(
    private val host: Host, auth: SshAuth,
    private val autoAttempt: Boolean = false,
    private val connected: () -> Unit
) : Closeable, SocketFactory {
    companion object {
        const val AUTO_LOGIN_MS = 15_000
        const val KEEP_ALIVE_MS = 20_000
    }

    private val closed = AtomicBoolean()
    private val socket = Socket()
    private val jsch = JSch()
    private val session = jsch.getSession(host.user, host.address, host.port).apply {
        setSocketFactory(this@SshTransport)
        setHostKeyRepository(auth)
        setConfig("PreferredAuthentications", if (autoAttempt) "publickey" else this@SshTransport.host.authenticationOrder)
        setConfig("StrictHostKeyChecking", "yes")
        setConfig("MaxAuthTries", "3")
        setConfig("max_input_buffer_size", "1048576")
        setConfig("host_certificate_to_key_fallback", "no")
        setUserInfo(auth)
        setDaemonThread(true)
        // JSch applies this read timeout after authentication, before it starts its reader.
        serverAliveInterval = KEEP_ALIVE_MS
        serverAliveCountMax = 5
    }

    @Volatile private var channel: ChannelExec? = null
    val exitCode get() = channel?.exitStatus ?: -1

    fun login(privateKey: ByteArray?) {
        try {
            if (host.mode == "key") {
                if (privateKey == null) throw UserError("selectKey")
                jsch.addIdentity("pocket", privateKey, null, null)
            }
            if (closed.get()) throw CancellationException()
            // Never preset a password. The interactive callback must see each server prompt.
            session.connect(if (autoAttempt) AUTO_LOGIN_MS else 180_000)
        } finally {
            privateKey?.fill(0)
            jsch.removeAllIdentity()
        }
    }

    fun openCore(listener: (JSONObject) -> Unit, terminalData: (String, ByteArray) -> Unit): CoreClient {
        if (closed.get()) throw CancellationException()
        val exec = session.openChannel("exec") as ChannelExec
        channel = exec
        exec.setCommand(host.command())
        exec.setPty(false)
        val client = CoreClient(exec.inputStream, exec.outputStream, listener, terminalData)
        exec.connect(15_000)
        return client
    }

    fun mediaSessionAlive(): Boolean = !closed.get() && session.isConnected

    fun readMedia(image: TerminalMediaTarget.Image, cancel: MediaCancellation): ByteArray {
        cancel.check()
        if (!mediaSessionAlive()) throw MediaFailure("mediaInactive")
        val transfer = session.openChannel("subsystem") as ChannelSubsystem
        try {
            transfer.setSubsystem("sftp")
            transfer.setWantReply(true)
            transfer.setPty(false)
            val input = transfer.inputStream
            val output = transfer.outputStream
            cancel.bind(transfer::disconnect)
            cancel.check()
            transfer.connect(4_000)
            cancel.check()
            return TerminalMediaSftp(input, output, cancel::check).read(image)
        } finally {
            cancel.unbind()
            transfer.disconnect()
        }
    }

    override fun createSocket(address: String, port: Int): Socket {
        socket.connect(InetSocketAddress(address, port), 15_000)
        socket.keepAlive = true
        connected()
        return socket
    }

    // A global keepalive request is only valid after authentication. IGNORE needs no reply.
    fun keepLoginAlive() {
        if (!closed.get()) session.sendIgnore()
    }

    // Poll the socket while JSch is blocked on the login dialog. Never consume SSH bytes.
    fun disconnected(): Boolean {
        if (socket.isClosed) return true
        // On Android 9 fromSocket shares the SSH descriptor. Closing the wrapper closes SSH.
        if (Build.VERSION.SDK_INT < 29) return false
        return try {
            val copy = ParcelFileDescriptor.fromSocket(socket) ?: return socket.isClosed
            copy.use { descriptor ->
                val poll = StructPollfd().apply { fd = descriptor.fileDescriptor }
                Os.poll(arrayOf(poll), 0)
                poll.revents.toInt() and (OsConstants.POLLERR or OsConstants.POLLHUP) != 0
            }
        } catch (_: ErrnoException) {
            false
        } catch (_: UncheckedIOException) {
            socket.isClosed
        } catch (_: IOException) {
            false
        }
    }

    override fun getInputStream(socket: Socket) = socket.getInputStream()
    override fun getOutputStream(socket: Socket) = socket.getOutputStream()

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        try {
            socket.close()
        } catch (_: IOException) {
            // Network failures may already have closed the socket.
        }
        channel?.disconnect()
        session.disconnect()
    }
}
