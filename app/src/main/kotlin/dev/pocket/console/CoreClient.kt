package dev.pocket.console

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** Generation 1 uses a line-delimited hello, then multiplexes JSON-RPC and terminal bytes. */
internal class CoreClient(
    source: InputStream, sink: OutputStream, private val notify: (JSONObject) -> Unit
) {
    private companion object {
        const val DATA = 0
        const val CREDIT = 1
        const val CLOSE = 2
        const val RESIZE = 3
        const val FOCUS = 4
        const val LIMIT = 16 * 1024 * 1024
    }

    private val input = DataInputStream(source.buffered())
    private val output = sink.buffered()
    private val sequence = AtomicInteger(1)
    private data class Pending(val method: String, val tab: String, val started: Long = System.nanoTime())
    private val calls = ConcurrentHashMap<Int, Pending>()
    private val streams = ConcurrentHashMap<Int, String>()
    private val channels = ConcurrentHashMap<String, Int>()
    private val eventLine = ByteArrayOutputStream()
    private var updates = 0

    fun handshake(): String {
        val hello = json(
            "jsonrpc" to "2.0", "id" to 1, "method" to "hello",
            "params" to json("generation" to 1, "framed" to true)
        )
        output.write("$hello\n".toByteArray())
        output.flush()
        // Some servers print a banner before running the requested command.
        val line = ByteArrayOutputStream()
        repeat(256 * 1024) {
            val next = input.read()
            if (next < 0) throw EOFException("Herdr Core 未应答")
            if (next != '\n'.code) {
                line.write(next)
                return@repeat
            }
            val raw = line.toString("UTF-8").trim()
            line.reset()
            if (!raw.startsWith("{")) return@repeat
            val response = try {
                JSONObject(raw)
            } catch (_: JSONException) {
                return@repeat
            }
            if (response.optInt("id") != 1) return@repeat
            val result = response.optJSONObject("result")
            if (result == null || result.optInt("generation") != 1 || !result.optBoolean("framed")) {
                throw IOException("Herdr Core 协议不兼容，请检查 hc 版本")
            }
            return result.text("version")
        }
        throw IOException("无法识别 Herdr Core 的握手信息")
    }

    fun subscribe() = request("events.subscribe")
    fun refresh() = request("terminal.list")

    fun create(name: String, cwd: String, line: String) {
        val params = json("size" to json("cols" to 80, "rows" to 30), "no_parent" to true)
        if (name.isNotEmpty()) params.put("name", name)
        if (cwd.isNotEmpty()) params.put("cwd", cwd)
        if (line.isNotEmpty()) params.put("line", line)
        request("terminal.run", params)
    }

    fun attach(tab: String, address: String, cols: Int, rows: Int) {
        val params = json(
            "terminal" to address, "cols" to cols, "rows" to rows, "history" to 500,
            "display" to json("bg" to "#101318", "fg" to "#e3e5ea")
        )
        request("terminal.attach", params, tab)
    }

    fun input(tab: String, bytes: ByteArray) {
        frame(channels[tab] ?: return, DATA, bytes)
    }

    fun resize(tab: String, cols: Int, rows: Int) {
        val size = little(4).putShort(cols.toShort()).putShort(rows.toShort()).array()
        frame(channels[tab] ?: return, RESIZE, size)
    }

    fun focus(tab: String, active: Boolean) {
        frame(channels[tab] ?: return, FOCUS, byteArrayOf(if (active) 1 else 0))
    }

    fun acknowledge(tab: String, bytes: Int) {
        if (bytes > 0) credit(channels[tab] ?: return, bytes)
    }

    fun detach(tab: String) {
        val channel = channels.remove(tab) ?: return
        streams.remove(channel)
        frame(channel, CLOSE, ByteArray(0))
    }

    fun requestExpired(): Boolean {
        val now = System.nanoTime()
        return calls.values.any { now - it.started > 45_000_000_000L }
    }

    private fun little(size: Int) = ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN)

    private fun credit(channel: Int, bytes: Int) = frame(channel, CREDIT, little(4).putInt(bytes).array())

    private fun request(method: String, params: JSONObject = JSONObject(), tab: String = "") {
        val id = sequence.incrementAndGet()
        val message = json("jsonrpc" to "2.0", "id" to id, "method" to method, "params" to params)
        calls[id] = Pending(method, tab)
        frame(0, DATA, message.toString().toByteArray())
    }

    @Synchronized private fun frame(channel: Int, kind: Int, bytes: ByteArray) {
        if (bytes.size > LIMIT) throw IOException("数据帧超过 Herdr Core 上限")
        output.write(little(9).putInt(channel).put(kind.toByte()).putInt(bytes.size).array())
        output.write(bytes)
        output.flush()
    }

    /** Only the reader thread consumes frames. The UI returns credit after xterm finishes writing. */
    fun readFrame() {
        val channel = Integer.reverseBytes(input.readInt())
        val kind = input.readUnsignedByte()
        val length = Integer.reverseBytes(input.readInt())
        if (length !in 0..LIMIT) throw IOException("无效的 Herdr Core 数据帧")
        val payload = ByteArray(length)
        input.readFully(payload)
        when (channel) {
            0 -> if (kind == DATA) processReply(JSONObject(payload.toString(Charsets.UTF_8)))
            updates -> {
                if (kind == CLOSE) throw EOFException("会话订阅已结束")
                if (kind == DATA) {
                    changed(payload)
                    credit(channel, length)
                }
            }
            else -> {
                val tab = streams[channel] ?: return
                if (kind == CLOSE) {
                    streams.remove(channel)
                    if (channels.remove(tab, channel)) notify(json("type" to "ended", "tab" to tab))
                } else if (kind == DATA && channels[tab] == channel) {
                    val encoded = Base64.getEncoder().encodeToString(payload)
                    notify(json("type" to "data", "tab" to tab, "base64" to encoded))
                }
            }
        }
    }

    private fun processReply(reply: JSONObject) {
        val call = calls.remove(reply.optInt("id", -1)) ?: return
        val error = reply.optJSONObject("error")
        if (error != null) {
            if (call.method == "events.subscribe") throw IOException("无法订阅 Herdr 会话，请检查 hc 版本")
            notify(json("type" to "error", "method" to call.method, "tab" to call.tab,
                "message" to error.text("message").take(1024)))
            return
        }
        val result = reply.getJSONObject("result")
        when (call.method) {
            "events.subscribe" -> {
                updates = result.getInt("channel")
                if (updates == 0) throw IOException("无效的订阅通道")
                sendList(result)
            }
            "terminal.list" -> sendList(result)
            "terminal.run" -> notify(json("type" to "created", "terminal" to summary(result)))
            "terminal.attach" -> {
                val channel = result.getInt("channel")
                if (channel == 0 || channel == updates || streams.containsKey(channel)) {
                    throw IOException("无效的终端通道")
                }
                streams[channel] = call.tab
                channels[call.tab] = channel
                notify(json("type" to "attached", "tab" to call.tab))
            }
        }
    }

    private fun sendList(result: JSONObject) {
        val source = result.getJSONArray("terminals")
        val terminals = JSONArray()
        for (i in 0 until source.length()) {
            val terminal = source.getJSONObject(i)
            if (terminal.text("state") == "live") terminals.put(summary(terminal))
        }
        notify(json("type" to "list", "terminals" to terminals))
    }

    private fun changed(payload: ByteArray) {
        var refresh = false
        for (byte in payload) {
            if (byte != '\n'.code.toByte()) {
                if (eventLine.size() >= LIMIT) throw IOException("Herdr 事件过长")
                eventLine.write(byte.toInt())
                continue
            }
            if (eventLine.size() == 0) continue
            val event = JSONObject(eventLine.toString("UTF-8"))
            eventLine.reset()
            val type = event.optJSONObject("params")?.text("type")
            if (event.text("method") != "heartbeat" && type != "size" && type != "doc") refresh = true
        }
        if (refresh) notify(json("type" to "changed"))
    }
}

/** Only forward display fields. Process arguments and arbitrary labels can contain credentials. */
internal fun summary(terminal: JSONObject): JSONObject {
    val status = terminal.optJSONObject("status") ?: JSONObject()
    val foreground = terminal.optJSONObject("foreground") ?: JSONObject()
    val name = status.text("title").ifEmpty { terminal.text("name") }.ifEmpty { terminal.text("title") }
    return json(
        "address" to terminal.text("address"), "name" to name.take(512),
        "program" to status.text("app").ifEmpty { foreground.text("name") }.take(128),
        "status" to status.text("state").take(64), "message" to status.text("msg").take(2048),
        "where" to terminal.optJSONObject("labels")?.text("where").orEmpty().take(512),
        "cwd" to foreground.text("cwd").ifEmpty { terminal.text("cwd") }.take(2048)
    )
}
