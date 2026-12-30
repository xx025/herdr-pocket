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
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

internal typealias CoreReply = (JSONObject?, JSONObject?) -> Unit

/** Generation 1 uses a line-delimited hello, then multiplexes JSON-RPC and terminal bytes. */
internal class CoreClient(
    source: InputStream,
    sink: OutputStream,
    private val notify: (JSONObject) -> Unit,
    private val terminalData: (String, ByteArray) -> Unit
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
    private data class AttachTarget(val address: String, val createdMs: Long, val generation: Long?, val resume: Boolean)
    private data class Pending(
        val method: String, val tab: String, val handler: CoreReply?, val marker: String,
        val target: AttachTarget?,
        val started: Long = System.nanoTime(), val checking: Boolean = false
    )
    private val calls = ConcurrentHashMap<Int, Pending>()
    private val streams = ConcurrentHashMap<Int, String>()
    private val channels = ConcurrentHashMap<String, Int>()
    private val attachTargets = mutableMapOf<String, AttachTarget>()
    private val mediaBindings = mutableMapOf<String, Pair<MediaBinding, Int>>()
    private val eventLine = ByteArrayOutputStream()
    private var updates = 0
    private var methods = emptySet<String>()
    @Volatile private var latestList = 0
    private val workspaces = WorkspaceClient(notify) { method, params, handler ->
        request(method, params, handler = handler)
    }
    private val closing = TerminalCloseClient(notify) { method, params, handler ->
        request(method, params, handler = handler)
    }

    val canPin get() = "terminal.label" in methods
    val canClose get() = workspaces.readable && "terminal.kill" in methods && "terminal.list" in methods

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
            result.optJSONArray("methods")?.let { names ->
                methods = (0 until names.length()).map { names.optString(it) }.toSet()
            }
            workspaces.readable = "doc.get" in methods
            workspaces.writable = workspaces.readable && "doc.set" in methods
            return result.text("version")
        }
        throw IOException("无法识别 Herdr Core 的握手信息")
    }

    fun subscribe() {
        request("events.subscribe")
        workspaces.refresh()
    }

    fun refresh(layout: Boolean = true) {
        request("terminal.list")
        if (layout) workspaces.refresh()
    }

    fun renameWorkspace(data: JSONObject) = workspaces.rename(data)

    fun renameTab(data: JSONObject) = workspaces.renameTab(data)

    fun moveTab(data: JSONObject) = workspaces.moveTab(data)

    fun prepareClose(data: JSONObject) = closing.prepare(data, canClose)

    fun confirmClose(data: JSONObject) = closing.confirm(data)

    fun cancelClose(data: JSONObject) = closing.cancel(data.text("request"))

    fun pin(address: String, pinned: Boolean) {
        require(canPin && address.isNotEmpty())
        val labels = json("herdr.pinned" to if (pinned) "1" else "")
        request("terminal.label", json("terminal" to address, "labels" to labels)) { result, error ->
            val confirmed = result?.text("address") == address &&
                (result.optJSONObject("labels")?.text("herdr.pinned") == "1") == pinned
            notify(json("type" to "pinResult", "address" to address, "pinned" to pinned,
                "ok" to confirmed, "message" to error?.text("message")?.take(1024)))
            notify(json("type" to "changed"))
        }
    }

    fun create(data: JSONObject) {
        val params = json("size" to json("cols" to 80, "rows" to 30), "no_parent" to true,
            "display" to display(data.optBoolean("dark", true)))
        for (key in listOf("name", "cwd", "line")) {
            if (data.text(key).isNotEmpty()) params.put(key, data.text(key))
        }
        workspaces.create(data, params)
    }

    private fun display(dark: Boolean) = if (dark) {
        json("bg" to "#101318", "fg" to "#e3e5ea", "cursor" to "#a8c7fa")
    } else {
        json("bg" to "#ffffff", "fg" to "#202124", "cursor" to "#0b57d0")
    }

    fun attach(
        tab: String, address: String, cols: Int, rows: Int, dark: Boolean = true,
        createdMs: Long = 0, generation: Long? = null, resume: Boolean = false
    ) {
        val params = json(
            "terminal" to address, "cols" to cols, "rows" to rows, "history" to 1500,
            "display" to display(dark)
        )
        val target = AttachTarget(address, createdMs, generation, resume)
        synchronized(attachTargets) {
            attachTargets[tab] = target
            mediaBindings.remove(tab)
        }
        request("terminal.attach", params, tab, target)
    }

    fun mediaBindingIsLive(binding: MediaBinding): Boolean = synchronized(attachTargets) {
        val live = mediaBindings[binding.tab] ?: return false
        live.first == binding && channels[binding.tab] == live.second
    }

    // A stream can also close when a kept terminal loses its holder. Only
    // discard a missing page once the Core confirms a final state.
    fun checkTerminal(tab: String, address: String, check: String, afterExit: Boolean) {
        if (address.isEmpty() || check.isEmpty()) return
        fun checked(gone: Boolean, terminal: JSONObject? = null) {
            notify(json("type" to "terminalChecked", "address" to address, "tab" to tab,
                "request" to check, "gone" to gone, "createdMs" to (terminal?.optLong("created_ms") ?: 0L)))
        }
        if ("terminal.get" in methods) {
            request("terminal.get", json("terminal" to address)) { result, error ->
                val terminal = result?.takeIf { it.text("address") == address }
                checked(terminal?.finalState() == true || error?.terminalGone() == true,
                    terminal ?: error?.optJSONObject("data"))
            }
        } else if (afterExit) {
            // A legacy list can omit terminals from an offline peer. Only use absence
            // after a final notice, with a current snapshot that covers the address.
            request("terminal.list") { result, _ ->
                val items = result?.optJSONArray("terminals")
                val terminals = items?.objects()
                val terminal = terminals?.firstOrNull { it.text("address") == address }
                val covered = items != null && terminals != null && terminals.size == items.length() &&
                    terminals.all { it.text("address").isNotEmpty() } && result.covers(address)
                checked(terminal?.finalState() ?: covered, terminal)
            }
        } else {
            checked(false)
        }
    }

    private fun JSONArray.objects() = (0 until length()).mapNotNull(::optJSONObject)

    private fun JSONObject.covers(address: String): Boolean {
        if ('/' !in address) return true
        return address.count { it == '/' } == 1 && optJSONArray("machines")?.objects()?.any {
            it.text("name") == address.substringBefore('/') && it.text("state") == "connected"
        } == true
    }

    private fun JSONObject.finalState() = text("state") == "finished" &&
        (!optBoolean("keep") || text("reason") in setOf("exited", "killed"))

    private fun JSONObject.terminalGone() = optJSONObject("data")?.text("kind") in setOf("finished", "not_found")

    private fun finalClose(payload: ByteArray): Boolean {
        if (payload.isEmpty()) return false
        val reason = try {
            JSONObject(payload.toString(Charsets.UTF_8)).text("reason")
        } catch (_: JSONException) {
            return false
        }
        return reason == "exited" || reason == "killed"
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
        val channel = synchronized(attachTargets) {
            attachTargets.remove(tab)
            mediaBindings.remove(tab)
            channels.remove(tab)
        } ?: return
        streams.remove(channel)
        frame(channel, CLOSE, ByteArray(0))
    }

    fun requestExpired(now: Long = System.nanoTime()): Boolean {
        for ((id, call) in calls) {
            val age = now - call.started
            if (age <= 45_000_000_000L) continue
            // Resume triggers a list refresh even when the radio is still recovering.
            // Allow the SSH keepalive window and discard requests superseded by a newer list.
            if (call.method == "terminal.list" && call.handler == null) {
                if (id < latestList) {
                    calls.remove(id, call)
                    continue
                }
                if (age <= 120_000_000_000L) continue
            }
            val handler = call.handler
            if (handler == null) {
                // The reader may have claimed this reply while the timeout scan was in progress.
                if (calls.remove(id, call)) return true
                continue
            }
            if (call.method == "terminal.run") {
                // A command can be running before the reply. Retain the original ID
                // and look for its unique label in a refreshed terminal list.
                if (!call.checking && calls.replace(id, call, call.copy(checking = true))) {
                    handler(null, null)
                    notify(json("type" to "changed", "layout" to true))
                }
                continue
            }
            if (calls.remove(id, call)) handler(null, null)
        }
        return false
    }

    private fun little(size: Int) = ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN)

    private fun credit(channel: Int, bytes: Int) = frame(channel, CREDIT, little(4).putInt(bytes).array())

    private fun request(
        method: String, params: JSONObject = JSONObject(), tab: String = "",
        target: AttachTarget? = null, handler: CoreReply? = null
    ) {
        val id = sequence.incrementAndGet()
        val marker = if (method == "terminal.run" && canPin) {
            val labels = params.optJSONObject("labels") ?: JSONObject().also { params.put("labels", it) }
            WorkspaceLayout.freshId("run").also { labels.put("pocket.request", it) }
        } else ""
        val message = json("jsonrpc" to "2.0", "id" to id, "method" to method, "params" to params)
        calls[id] = Pending(method, tab, handler, marker, target)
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
                    val wasLive = synchronized(attachTargets) {
                        if (mediaBindings[tab]?.second == channel) mediaBindings.remove(tab)
                        channels.remove(tab, channel)
                    }
                    if (wasLive) {
                        notify(json("type" to "ended", "tab" to tab, "finished" to finalClose(payload)))
                    }
                } else if (kind == DATA && channels[tab] == channel) {
                    terminalData(tab, payload)
                }
            }
        }
    }

    private fun processReply(reply: JSONObject) {
        val id = reply.optInt("id", -1)
        val call = calls.remove(id) ?: return
        val error = reply.optJSONObject("error")
        if (call.handler != null) return call.handler(if (error == null) reply.optJSONObject("result") else null, error)
        if (error != null) {
            if (call.method == "events.subscribe") throw IOException("无法订阅 Herdr 会话，请检查 hc 版本")
            if (call.method == "terminal.attach") {
                val current = synchronized(attachTargets) {
                    if (attachTargets[call.tab] !== call.target) false
                    else {
                        attachTargets.remove(call.tab)
                        true
                    }
                }
                if (!current) return
                if (error.terminalGone()) {
                    notify(json("type" to "ended", "tab" to call.tab, "finished" to true))
                    return
                }
            }
            notify(json("type" to "error", "method" to call.method, "tab" to call.tab,
                "message" to error.text("message").take(1024)))
            return
        }
        val result = reply.getJSONObject("result")
        when (call.method) {
            "events.subscribe" -> {
                updates = result.getInt("channel")
                if (updates == 0) throw IOException("无效的订阅通道")
                sendList(id, result)
            }
            "terminal.list" -> sendList(id, result)
            "terminal.attach" -> {
                val channel = result.getInt("channel")
                if (channel == 0 || channel == updates || streams.containsKey(channel)) {
                    throw IOException("无效的终端通道")
                }
                val actual = result.optJSONObject("terminal")
                val target = checkNotNull(call.target)
                val created = actual?.optLong("created_ms") ?: 0L
                val differentTerminal = when {
                    target.resume && (target.createdMs <= 0 || created <= 0) -> true
                    actual == null -> false
                    actual.text("address") != target.address -> true
                    else -> target.createdMs > 0 && created > 0 && created != target.createdMs
                }
                val current = synchronized(attachTargets) {
                    if (attachTargets[call.tab] !== target) false
                    else {
                        attachTargets.remove(call.tab)
                        if (!differentTerminal) {
                            streams[channel] = call.tab
                            channels[call.tab] = channel
                            if (target.generation != null && target.createdMs > 0 && actual != null &&
                                actual.optLong("created_ms") == target.createdMs) {
                                mediaBindings[call.tab] =
                                    MediaBinding(call.tab, target.address, target.createdMs, target.generation) to channel
                            }
                        }
                        true
                    }
                }
                if (!current || differentTerminal) {
                    frame(channel, CLOSE, ByteArray(0))
                    if (current) {
                        notify(json("type" to "error", "tab" to call.tab, "reason" to "sessionChanged"))
                        notify(json("type" to "changed"))
                    }
                    return
                }
                notify(json("type" to "attached", "tab" to call.tab))
            }
        }
    }

    private fun sendList(id: Int, result: JSONObject) {
        if (id < latestList) return
        latestList = id
        val source = result.getJSONArray("terminals")
        val terminals = JSONArray()
        val checking = calls.entries.filter { it.value.checking && it.value.marker.isNotEmpty() }
            .associateBy { it.value.marker }
        for (i in 0 until source.length()) {
            val terminal = source.getJSONObject(i)
            if (terminal.text("state") != "live") continue
            terminals.put(summary(terminal))
            val marker = terminal.optJSONObject("labels")?.text("pocket.request") ?: continue
            val pending = checking[marker] ?: continue
            if (calls.remove(pending.key, pending.value)) pending.value.handler?.invoke(terminal, null)
        }
        notify(json("type" to "list", "terminals" to terminals))
    }

    private fun changed(payload: ByteArray) {
        var refresh = false
        var layout = false
        for (byte in payload) {
            if (byte != '\n'.code.toByte()) {
                if (eventLine.size() >= LIMIT) throw IOException("Herdr 事件过长")
                eventLine.write(byte.toInt())
                continue
            }
            if (eventLine.size() == 0) continue
            val event = JSONObject(eventLine.toString("UTF-8"))
            eventLine.reset()
            val params = event.optJSONObject("params")
            if (event.text("method") == "heartbeat") continue
            when (params?.text("type")) {
                "size" -> Unit
                "finished", "removed" -> {
                    val address = params.text("terminal")
                    if (address.isNotEmpty() && event.text("method") == "event") {
                        val createdMs = params.optJSONObject("data")?.optLong("created_ms") ?: 0L
                        notify(json("type" to "terminalGone", "address" to address, "createdMs" to createdMs))
                    }
                    refresh = true
                }
                "doc" -> if (workspaces.readable && params.optJSONObject("data")?.text("name") == WorkspaceLayout.NAME) {
                    closing.layoutChanged()
                    layout = true
                }
                else -> refresh = true
            }
        }
        if (refresh || layout) notify(json("type" to "changed", "layout" to layout))
    }
}

/** Only forward display fields. Process arguments and arbitrary labels can contain credentials. */
internal fun summary(terminal: JSONObject): JSONObject {
    val status = terminal.optJSONObject("status") ?: JSONObject()
    val foreground = terminal.optJSONObject("foreground") ?: JSONObject()
    val labels = terminal.optJSONObject("labels") ?: JSONObject()
    val name = status.text("title").ifEmpty { terminal.text("name") }.ifEmpty { terminal.text("title") }
    return json(
        "address" to terminal.text("address"), "name" to name.take(512),
        "program" to status.text("app").ifEmpty { foreground.text("name") }.take(128),
        "status" to status.text("state").take(64), "message" to status.text("msg").take(2048),
        "statusMs" to terminal.optLong("status_ms", 0L), "turn" to terminal.optLong("turn", -1L),
        "createdMs" to terminal.optLong("created_ms", 0L), "seen" to labels.optLong("herdr.seen", -1L),
        "where" to labels.text("where").take(512), "parent" to terminal.text("parent"),
        "space" to labels.text("herdr.space"), "workspaceTab" to labels.text("herdr.tab"),
        "pinned" to (labels.text("herdr.pinned") == "1"),
        "cwd" to foreground.text("cwd").ifEmpty { terminal.text("cwd") }.take(2048)
    ).apply {
        val state = status.text("state")
        if (state == "blocked") {
            when (val kind = status.text("kind")) {
                "permission", "question", "auth" -> put("statusKind", kind)
            }
        }
        if (state == "working" || state == "blocked") {
            val progress = status.opt("progress")
            if ((progress is Int || progress is Long) && (progress as Number).toLong() in 0L..100L) {
                put("progress", progress.toInt())
            }
        }
    }
}
