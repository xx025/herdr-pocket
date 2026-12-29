package dev.pocket.console

import org.json.JSONObject
import java.util.concurrent.atomic.AtomicInteger

/** Each edit reads the latest desktop document and writes with its exact revision. */
internal class WorkspaceClient(
    private val notify: (JSONObject) -> Unit,
    private val request: (String, JSONObject, CoreReply) -> Unit
) {
    var readable = false
    var writable = false
    private val reads = AtomicInteger()
    private var latestVersion = -1L

    fun refresh() {
        if (readable) read {}
    }

    private fun read(done: (WorkspaceLayout?) -> Unit) {
        val number = reads.incrementAndGet()
        request("doc.get", json("name" to WorkspaceLayout.NAME)) { result, _ ->
            val layout = try {
                result?.let { WorkspaceLayout(it) }
            } catch (_: IllegalArgumentException) {
                null
            }
            if (layout == null) {
                if (number == reads.get()) notify(json("type" to "layoutUnavailable"))
            } else if (layout.version >= latestVersion) {
                latestVersion = layout.version
                notify(json("type" to "layout", "spaces" to layout.display, "writable" to writable))
            }
            done(layout)
        }
    }

    fun rename(data: JSONObject) {
        val name = data.text("name").trim()
        val id = data.text("space")
        if (!writable || id.isBlank() || !validName(name)) return problem(data, "workspaceUnavailable")
        edit(data, false) { layout -> layout.rename(id, data.text("previous"), name) }
    }

    fun renameTab(data: JSONObject) {
        val space = data.opt("space")
        val tabId = data.opt("tabId")
        val previous = data.opt("previous")
        val name = (data.opt("name") as? String)?.trim()
        // An explicit empty name restores the desktop's automatic title.
        if (!readable || !writable || space !is String || space.isBlank() || tabId !is String ||
            tabId.isBlank() || previous !is String || name == null) return problem(data, "workspaceUnavailable")
        if (name.isNotEmpty() && !validName(name)) return problem(data, "invalidTabName")
        edit(data, false, conflictReason = "tabChanged") { layout -> layout.renameTab(space, tabId, previous, name) }
    }

    fun moveTab(data: JSONObject) {
        val space = data.opt("space")
        val tabId = data.opt("tabId")
        val toIndex = data.optInt("toIndex", -1)
        val rawOrder = data.optJSONArray("expectedOrder")
        if (!readable || !writable || space !is String || space.isBlank() || tabId !is String ||
            tabId.isBlank() || rawOrder == null || rawOrder.length() < 2) {
            return problem(data, "workspaceUnavailable")
        }
        val expectedOrder = mutableListOf<String>()
        for (i in 0 until rawOrder.length()) {
            val item = rawOrder.opt(i)
            if (item !is String || item.isBlank()) return problem(data, "workspaceUnavailable")
            expectedOrder.add(item)
        }
        if (toIndex !in expectedOrder.indices || tabId !in expectedOrder) {
            return problem(data, "workspaceChanged")
        }
        edit(data, false, conflictReason = "workspaceChanged") { layout ->
            layout.moveTab(space, tabId, toIndex, expectedOrder)
        }
    }

    private fun validName(name: String) = name.length in 1..96 && name.none { it.isISOControl() }

    fun create(data: JSONObject, params: JSONObject) {
        val newName = data.text("newWorkspace").trim()
        val space = if (newName.isEmpty()) data.text("space") else WorkspaceLayout.freshId("sp")
        if (space.isEmpty()) return runTerminal(data, params) {}
        if (!writable || (newName.isNotEmpty() && !validName(newName))) return problem(data, "workspaceUnavailable")
        val tab = WorkspaceLayout.freshId("tb")
        read { layout ->
            if (layout == null || layout.contains(space) != newName.isEmpty()) {
                return@read problem(data, "workspaceChanged")
            }
            params.put("keep", true)
            params.put("labels", json("herdr.space" to space, "herdr.tab" to tab))
            runTerminal(data, params) { address ->
                // Retrying a version conflict can only replay the document edit, never the command.
                edit(data, true) { current -> current.addTerminal(space, newName, tab, address) }
            }
        }
    }

    private fun runTerminal(data: JSONObject, params: JSONObject, created: (String) -> Unit) {
        val token = data.text("request")
        request("terminal.run", params) { result, error ->
            if (error != null) {
                notify(json("type" to "error", "request" to token, "reason" to "terminalUnavailable",
                    "message" to error.text("message").take(1024)))
            } else if (result == null || result.text("address").isEmpty()) {
                notify(json("type" to "createUnknown", "request" to token))
            } else {
                notify(json("type" to "created", "request" to token, "terminal" to summary(result)))
                created(result.text("address"))
            }
        }
    }

    private fun edit(
        data: JSONObject, started: Boolean, retries: Int = 2, conflictReason: String = "workspaceChanged",
        change: (WorkspaceLayout) -> Boolean
    ) {
        fun fail(reason: String, error: JSONObject? = null) {
            if (started) notify(json("type" to "error", "reason" to "workspacePartial"))
            else problem(data, reason, error)
        }
        fun saved() {
            notify(json("type" to "workspaceSaved", "request" to data.text("request")))
        }
        read { layout ->
            if (layout == null) return@read fail("workspaceUnavailable")
            val changed = try {
                change(layout)
            } catch (_: IllegalArgumentException) {
                return@read fail(conflictReason)
            }
            if (!changed) return@read saved()
            if (layout.document.toString().toByteArray().size > 1024 * 1024) return@read fail("workspaceTooLarge")
            val params = json("name" to WorkspaceLayout.NAME, "version" to layout.version, "value" to layout.document)
            request("doc.set", params) { result, error ->
                val conflict = error?.optJSONObject("data")?.text("kind") == "conflict"
                when {
                    conflict && retries > 0 -> edit(data, started, retries - 1, conflictReason, change)
                    conflict -> fail(conflictReason)
                    result == null && error == null -> {
                        fail("workspaceUnavailable")
                        refresh()
                    }
                    result == null || result.optLong("version", -1) <= layout.version -> fail("workspaceUnavailable", error)
                    else -> {
                        latestVersion = maxOf(latestVersion, result.getLong("version"))
                        saved()
                        refresh()
                    }
                }
            }
        }
    }

    private fun problem(data: JSONObject, reason: String, error: JSONObject? = null) {
        notify(json("type" to "error", "request" to data.text("request"), "reason" to reason,
            "message" to error?.text("message")?.take(1024)))
    }
}
