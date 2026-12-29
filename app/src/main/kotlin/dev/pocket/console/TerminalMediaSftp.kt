package dev.pocket.console

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.CancellationException

internal const val MEDIA_FILE_LIMIT = 8 * 1024 * 1024

internal class MediaFailure(val key: String) : IOException(key)

/** A single foreground transfer. Channel teardown is dispatched off the UI thread. */
internal class MediaCancellation(private val dispatchClose: (() -> Unit) -> Unit) {
    @Volatile private var cancelled = false
    private var onCancel: (() -> Unit)? = null

    @Synchronized
    fun bind(close: () -> Unit) {
        if (cancelled) dispatchClose(close) else onCancel = close
    }

    fun check() {
        if (cancelled || Thread.currentThread().isInterrupted) throw CancellationException()
    }

    fun cancel() {
        val close = synchronized(this) {
            if (cancelled) return
            cancelled = true
            onCancel.also { onCancel = null }
        }
        if (close != null) dispatchClose(close)
    }

    @Synchronized
    fun unbind() { onCancel = null }
}

/** SFTP v3 subset for a single literal path. FSTAT validates the opened handle before any READ. */
internal class TerminalMediaSftp(input: InputStream, output: OutputStream, private val current: () -> Unit) {
    private val input = DataInputStream(input)
    private val output = DataOutputStream(output)
    private var sequence = 0

    fun read(image: TerminalMediaTarget.Image): ByteArray {
        send(INIT) { writeInt(3) }
        val version = receive()
        if (version.type != VERSION || version.body.readInt() != 3) throw MediaFailure("mediaReadFailed")

        val path = image.text.toByteArray(Charsets.UTF_8)
        val lookup = request(LSTAT) { string(path) }
        val size = lookup.regularSize()
        val opened = request(OPEN) {
            string(path)
            writeInt(1) // SSH_FXF_READ
            writeInt(0) // No creation attributes.
        }
        if (opened.type != HANDLE) throw MediaFailure("mediaReadFailed")
        val handle = opened.body.string(256)
        if (handle.isEmpty() || opened.body.available() != 0) throw MediaFailure("mediaReadFailed")
        if (request(FSTAT) { string(handle) }.regularSize() != size) throw MediaFailure("mediaReadFailed")

        val bytes = ByteArray(size)
        var offset = 0
        while (offset < size) {
            val wanted = minOf(CHUNK, size - offset)
            val reply = readAt(handle, offset, wanted)
            if (reply.type != DATA) throw MediaFailure("mediaReadFailed")
            val count = reply.body.readInt()
            if (count !in 1..wanted || reply.body.available() != count) throw MediaFailure("mediaReadFailed")
            reply.body.readFully(bytes, offset, count)
            offset += count
        }
        val eof = readAt(handle, size, 1)
        if (eof.type != STATUS || eof.body.readInt() != 1) throw MediaFailure("mediaReadFailed")
        val close = request(CLOSE) { string(handle) }
        if (close.type != STATUS || close.body.readInt() != 0) throw MediaFailure("mediaReadFailed")
        return bytes
    }

    private fun readAt(handle: ByteArray, offset: Int, amount: Int) = request(READ) {
        string(handle)
        writeLong(offset.toLong())
        writeInt(amount)
    }

    private fun Packet.regularSize(): Int {
        if (type == STATUS) throw MediaFailure("mediaReadFailed")
        if (type != ATTRS) throw MediaFailure("mediaReadFailed")
        val flags = body.readInt()
        if (flags and 5 != 5) throw MediaFailure("mediaUnsupportedFile")
        val size = body.readLong()
        if (flags and 2 != 0) {
            body.readInt() // UID
            body.readInt() // GID
        }
        if (body.readInt() and 0xF000 != 0x8000) throw MediaFailure("mediaUnsupportedFile")
        if (size !in 1..MEDIA_FILE_LIMIT.toLong()) throw MediaFailure("mediaTooLarge")
        return size.toInt()
    }

    private fun request(type: Int, fields: DataOutputStream.() -> Unit): Packet {
        val id = ++sequence
        send(type) {
            writeInt(id)
            fields()
        }
        return receive().also { if (it.body.readInt() != id) throw MediaFailure("mediaReadFailed") }
    }

    private fun send(type: Int, fields: DataOutputStream.() -> Unit) {
        current()
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).apply {
            writeByte(type)
            fields()
        }
        output.writeInt(bytes.size())
        bytes.writeTo(output)
        output.flush()
    }

    private fun receive(): Packet {
        current()
        val length = input.readInt()
        if (length !in 5..MAX_PACKET) throw MediaFailure("mediaReadFailed")
        val bytes = ByteArray(length)
        input.readFully(bytes)
        current()
        val body = DataInputStream(ByteArrayInputStream(bytes))
        return Packet(body.readUnsignedByte(), body)
    }

    private fun DataOutputStream.string(data: ByteArray) {
        writeInt(data.size)
        write(data)
    }

    private fun DataInputStream.string(limit: Int): ByteArray {
        val count = readInt()
        if (count !in 0..limit || count > available()) throw MediaFailure("mediaReadFailed")
        return ByteArray(count).also(::readFully)
    }

    private data class Packet(val type: Int, val body: DataInputStream)

    private companion object {
        const val INIT = 1
        const val VERSION = 2
        const val OPEN = 3
        const val CLOSE = 4
        const val READ = 5
        const val LSTAT = 7
        const val FSTAT = 8
        const val STATUS = 101
        const val HANDLE = 102
        const val DATA = 103
        const val ATTRS = 105
        const val CHUNK = 32 * 1024
        const val MAX_PACKET = CHUNK + 1024
    }
}
