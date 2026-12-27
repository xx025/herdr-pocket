package dev.pocket.console

import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.JSch
import com.jcraft.jsch.SocketFactory
import org.json.JSONObject
import java.io.Closeable
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean

/** One SSH login per profile. Herdr multiplexes all terminal streams on a single exec channel. */
internal class SshTransport(private val host: Host, auth: SshAuth, private val connected: () -> Unit) : Closeable, SocketFactory {
    private val closed = AtomicBoolean()
    private val socket = Socket()
    private val jsch = JSch()
    private val session = jsch.getSession(host.user, host.address, host.port).apply {
        setSocketFactory(this@SshTransport)
        setHostKeyRepository(auth)
        setConfig("PreferredAuthentications", this@SshTransport.host.authenticationOrder)
        setConfig("StrictHostKeyChecking", "yes")
        setConfig("MaxAuthTries", "3")
        setConfig("max_input_buffer_size", "1048576")
        setConfig("host_certificate_to_key_fallback", "no")
        setUserInfo(auth)
        setDaemonThread(true)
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
            session.connect(180_000)
            session.serverAliveInterval = 20_000
            session.serverAliveCountMax = 3
        } finally {
            privateKey?.fill(0)
            jsch.removeAllIdentity()
        }
    }

    fun openCore(listener: (JSONObject) -> Unit): CoreClient {
        if (closed.get()) throw CancellationException()
        val exec = session.openChannel("exec") as ChannelExec
        channel = exec
        exec.setCommand(host.command())
        exec.setPty(false)
        val client = CoreClient(exec.inputStream, exec.outputStream, listener)
        exec.connect(15_000)
        return client
    }

    override fun createSocket(address: String, port: Int): Socket {
        socket.connect(InetSocketAddress(address, port), 15_000)
        connected()
        return socket
    }

    // Poll the socket while JSch is blocked on the login dialog. Never consume SSH bytes.
    fun disconnected(): Boolean {
        if (socket.isClosed) return true
        return try {
            ParcelFileDescriptor.fromSocket(socket).use { descriptor ->
                val poll = StructPollfd().apply { fd = descriptor.fileDescriptor }
                Os.poll(arrayOf(poll), 0)
                poll.revents.toInt() and (OsConstants.POLLERR or OsConstants.POLLHUP) != 0
            }
        } catch (_: ErrnoException) {
            false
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
