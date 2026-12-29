package dev.pocket.console

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Keep the writable desktop document native and project only display fields across the bridge. */
internal class WorkspaceLayout(result: JSONObject) {
    val version: Long
    val document: JSONObject
    val display = JSONArray()
    private val spaces = mutableMapOf<String, JSONObject>()
    private val tabSpaces = mutableMapOf<String, String>()
    private val paneTabs = mutableMapOf<String, String>()
    private val mixedTabs = mutableSetOf<String>()
    private val paneLocations = mutableMapOf<String, Location>()

    data class Location(
        val space: String, val tab: String, val spaceName: String, val tabName: String,
        val addresses: Set<String>, val mixed: Boolean, val last: Boolean
    )

    fun location(address: String) = paneLocations[address]

    init {
        val revision = result.opt("version")
        require(revision is Int || revision is Long)
        version = result.getLong("version")
        require(version >= 0 && result.has("value"))
        document = if (version == 0L && result.isNull("value")) {
            json("spaces" to JSONArray())
        } else {
            requireNotNull(result.optJSONObject("value"))
        }
        for (space in document.objects("spaces")) {
            val spaceId = space.identifier()
            require(spaces.put(spaceId, space) == null)
            val tabs = JSONArray()
            for (tab in space.objects("tabs")) {
                val tabId = tab.identifier()
                require(tabSpaces.put(tabId, spaceId) == null)
                val panes = JSONArray()
                val tree = collect(requireNotNull(tab.optJSONObject("root")), tabId, panes, 0)
                tabs.put(json("id" to tabId, "name" to tab.title(), "panes" to panes, "tree" to tree))
                val addresses = (0 until panes.length()).map { panes.getJSONObject(it).text("address") }.toSet()
                val location = Location(spaceId, tabId, space.title(), tab.title(), addresses,
                    tabId in mixedTabs, space.getJSONArray("tabs").length() == 1)
                for (address in addresses) paneLocations[address] = location
            }
            display.put(json("id" to spaceId, "name" to space.title(), "tabs" to tabs))
        }
    }

    private fun JSONObject.identifier(): String {
        return requireNotNull(displayId("id"))
    }

    private fun JSONObject.displayId(key: String) = (opt(key) as? String)
        ?.takeIf { it.isNotBlank() && it.length <= 512 && it.none(Char::isISOControl) }

    private fun JSONObject.title(): String {
        require(isNull("name") || opt("name") is String)
        return text("name")
    }

    private fun JSONObject.objects(key: String): List<JSONObject> {
        val items = requireNotNull(optJSONArray(key))
        return List(items.length()) { requireNotNull(items.optJSONObject(it)) }
    }

    private fun collect(node: JSONObject, tabId: String, panes: JSONArray, depth: Int): JSONObject {
        require(depth <= 64)
        val type = node.text("type")
        val view = json("type" to "placeholder")
        node.displayId("id")?.let { view.put("id", it) }
        if (node.opt("hidden") == true) view.put("hidden", true)
        displaySize(node.optJSONObject("size"))?.let { view.put("size", it) }
        if (type == "block") {
            val content = requireNotNull(node.optJSONObject("content"))
            if (!content.has("terminal") || content.has("mod")) mixedTabs.add(tabId)
            if (!content.has("terminal")) return view
            val address = content.opt("terminal")
            require(address is String && address.isNotBlank() && paneTabs.put(address, tabId) == null)
            val name = node.title()
            panes.put(json("address" to address, "name" to name))
            if (!content.has("mod")) view.put("type", "terminal").put("address", address)
            return view
        }
        if (type != "row" && type != "column") mixedTabs.add(tabId)
        val children = node.objects("children").map { collect(it, tabId, panes, depth + 1) }
        when (type) {
            "row", "column", "stack" -> view.put("type", type).put("children", JSONArray(children))
        }
        if (type == "stack") {
            val active = node.displayId("active")
            if (active != null && children.count { it.opt("id") == active } == 1) view.put("active", active)
        }
        return view
    }

    private fun displaySize(size: JSONObject?): JSONObject? {
        if (size == null) return null
        for (key in listOf("px", "weight")) {
            val value = (size.opt(key) as? Number)?.toDouble() ?: continue
            if (value.isFinite() && value > 0) return json(key to value)
        }
        return null
    }

    fun contains(space: String) = space in spaces

    fun rename(space: String, previous: String, name: String) =
        requireNotNull(spaces[space]).renameTo(previous, name)

    fun renameTab(space: String, tabId: String, previous: String, name: String): Boolean {
        require(tabSpaces[tabId] == space)
        val target = requireNotNull(spaces[space]).objects("tabs").single { it.identifier() == tabId }
        return target.renameTo(previous, name)
    }

    fun moveTab(space: String, tabId: String, toIndex: Int, expectedOrder: List<String>): Boolean {
        require(tabSpaces[tabId] == space)
        require(expectedOrder.size >= 2 && expectedOrder.distinct().size == expectedOrder.size)
        require(tabId in expectedOrder && toIndex in expectedOrder.indices)
        val desiredOrder = expectedOrder.toMutableList().apply {
            remove(tabId)
            add(toIndex, tabId)
        }
        if (desiredOrder == expectedOrder) return false
        val targetSpace = requireNotNull(spaces[space])
        val allTabs = targetSpace.objects("tabs")
        val memberSet = expectedOrder.toSet()
        val currentOrder = allTabs.map { it.identifier() }.filter { it in memberSet }
        if (currentOrder == desiredOrder) return false
        require(currentOrder == expectedOrder)
        val byId = allTabs.associateBy { it.identifier() }
        var slot = 0
        val nextTabs = JSONArray()
        for (tab in allTabs) {
            val id = tab.identifier()
            if (id in memberSet) nextTabs.put(byId.getValue(desiredOrder[slot++]))
            else nextTabs.put(tab)
        }
        targetSpace.put("tabs", nextTabs)
        return true
    }

    private fun JSONObject.renameTo(previous: String, name: String): Boolean {
        if (title() == name) return false
        require(title() == previous)
        put("name", name)
        return true
    }

    /** A desktop watching terminal.run may have already adopted this tab or named it. */
    fun addTerminal(space: String, newName: String, tab: String, address: String): Boolean {
        require(address.isNotBlank())
        val existing = spaces[space]
        val target = existing ?: run {
            require(newName.isNotEmpty())
            json("id" to space, "name" to newName, "folder" to "", "tabs" to JSONArray())
                .also { document.getJSONArray("spaces").put(it) }
        }
        var changed = false
        if (newName.isNotEmpty() && existing != null) {
            require(tabSpaces[tab] == space && paneTabs[address] == tab)
            changed = rename(space, "", newName)
        }
        if (tab in tabSpaces || address in paneTabs) {
            require(tabSpaces[tab] == space && paneTabs[address] == tab)
            return changed
        }
        val block = json("type" to "block", "id" to freshId("p"), "content" to json("terminal" to address))
        val root = json("type" to "row", "id" to tab, "children" to JSONArray().put(block))
        target.getJSONArray("tabs").put(json("id" to tab, "name" to "", "root" to root))
        return true
    }

    companion object {
        const val NAME = "herdr-app"
        fun freshId(prefix: String) = prefix + UUID.randomUUID().toString().replace("-", "")
    }
}
