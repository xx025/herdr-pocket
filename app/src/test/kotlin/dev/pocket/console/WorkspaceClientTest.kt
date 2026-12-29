package dev.pocket.console

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WorkspaceClientTest {
    private data class Call(val method: String, val params: JSONObject, val reply: CoreReply)
    private val calls = ArrayDeque<Call>()
    private val events = mutableListOf<JSONObject>()
    private val client = WorkspaceClient({ events.add(it) }) { method, params, reply ->
        calls.addLast(Call(method, params, reply))
    }.apply {
        readable = true
        writable = true
    }

    private fun take(method: String): Call = calls.removeFirst().also { assertEquals(method, it.method) }

    private fun desktop(version: Int = 1, name: String = "Lab"): JSONObject {
        val data = JSONObject("""{"spaces":[{"name":"","id":"sp1","folder":"/example","tabs":[
            {"name":"Work","id":"tb1","root":{"type":"row","id":"tb1","children":[
                {"type":"block","id":"p1","content":{"terminal":"t1"}},
                {"type":"column","children":[
                    {"type":"block","id":"p2","name":"Output","content":{"terminal":"t2"}},
                    {"type":"block","id":"p3","content":{"mod":"preview","props":{"private":"hidden"}}}
                ]}
            ]}}
        ]}],"extras":{"unknown":"preserve"}}""")
        data.getJSONArray("spaces").getJSONObject(0).put("name", name)
        return json("value" to data, "version" to version)
    }

    private fun conflict() = json("data" to json("kind" to "conflict"))

    private fun tabEdit(name: String = "Phone") = json("request" to "change",
        "space" to "sp1", "tabId" to "tb1", "previous" to "Work", "name" to name)

    private fun firstSpace(result: JSONObject) = result.getJSONObject("value").getJSONArray("spaces").getJSONObject(0)

    @Test fun layoutEventCarriesTheNestedDisplayTreeWithoutDesktopPrivateFields() {
        val snapshot = desktop()
        val root = firstSpace(snapshot).getJSONArray("tabs").getJSONObject(0).getJSONObject("root")
        val children = root.getJSONArray("children")
        children.getJSONObject(0).put("size", json("weight" to 2.5, "private" to "omit"))
        val column = children.getJSONObject(1)
        val stack = json("type" to "stack", "id" to "st1", "active" to "p3",
            "size" to json("px" to 240), "header" to json("props" to "omit"),
            "children" to column.getJSONArray("children"))
        column.put("children", JSONArray().put(stack))
        stack.getJSONArray("children").getJSONObject(0)
            .put("hidden", true).put("size", json("px" to -10, "weight" to "2"))
        val original = snapshot.toString()

        client.refresh()
        take("doc.get").reply(snapshot, null)

        val tab = events.last().getJSONArray("spaces").getJSONObject(0)
            .getJSONArray("tabs").getJSONObject(0)
        val tree = tab.getJSONObject("tree")
        assertEquals("row", tree.getString("type"))
        assertEquals("tb1", tree.getString("id"))
        val projectedChildren = tree.getJSONArray("children")
        assertEquals(2.5, projectedChildren.getJSONObject(0).getJSONObject("size").getDouble("weight"), 0.0)
        val projectedColumn = projectedChildren.getJSONObject(1)
        assertEquals("column", projectedColumn.getString("type"))
        assertFalse(projectedColumn.has("id"))
        val projectedStack = projectedColumn.getJSONArray("children").getJSONObject(0)
        assertEquals("stack", projectedStack.getString("type"))
        assertEquals("p3", projectedStack.getString("active"))
        assertEquals(240.0, projectedStack.getJSONObject("size").getDouble("px"), 0.0)
        val projectedPanes = projectedStack.getJSONArray("children")
        assertEquals("t2", projectedPanes.getJSONObject(0).getString("address"))
        assertTrue(projectedPanes.getJSONObject(0).getBoolean("hidden"))
        assertFalse(projectedPanes.getJSONObject(0).has("size"))
        assertEquals("placeholder", projectedPanes.getJSONObject(1).getString("type"))
        assertEquals("p3", projectedPanes.getJSONObject(1).getString("id"))
        assertFalse(tree.toString().contains("private"))
        assertFalse(tree.toString().contains("omit"))
        assertEquals(listOf("t1", "t2"), (0..1).map {
            tab.getJSONArray("panes").getJSONObject(it).getString("address")
        })
        assertEquals(original, snapshot.toString())
    }

    @Test fun futureContainersRemainReachableInTheExistingPaneList() {
        val snapshot = desktop()
        val root = firstSpace(snapshot).getJSONArray("tabs").getJSONObject(0).getJSONObject("root")
        root.getJSONArray("children").getJSONObject(1)
            .put("type", "future-layout").put("id", "x1")

        val layout = WorkspaceLayout(snapshot)
        val tab = layout.display.getJSONObject(0).getJSONArray("tabs").getJSONObject(0)
        val unknown = tab.getJSONObject("tree").getJSONArray("children").getJSONObject(1)
        assertEquals("placeholder", unknown.getString("type"))
        assertFalse(unknown.has("children"))
        assertEquals(setOf("t1", "t2"), layout.location("t2")?.addresses)
        assertEquals(true, layout.location("t2")?.mixed)
    }

    @Test fun tabRenameOnlyChangesOneNameAndPreservesTheLatestSplitDocument() {
        client.renameTab(tabEdit("   Build  测试  "))
        take("doc.get").reply(desktop(), null)
        take("doc.set").reply(null, conflict())
        val latest = desktop(3, "Updated on desktop")
        val tabs = firstSpace(latest).getJSONArray("tabs")
        tabs.put(json("id" to "tb2", "name" to "Work", "root" to json("type" to "row", "children" to JSONArray())))
        tabs.getJSONObject(0).put("custom", 5)
        val expected = JSONObject(latest.toString())
        firstSpace(expected).getJSONArray("tabs").getJSONObject(0).put("name", "Build  测试")
        take("doc.get").reply(latest, null)
        val write = take("doc.set")
        assertEquals(3, write.params.getInt("version"))
        assertEquals(expected.getJSONObject("value").toString(), write.params.getJSONObject("value").toString())
        write.reply(json("version" to 4), null)
        assertEquals("workspaceSaved", events.last().text("type"))
        assertEquals("change", events.last().text("request"))
        take("doc.get").reply(expected.put("version", 4), null)
        assertEquals("Build  测试", events.last().getJSONArray("spaces").getJSONObject(0)
            .getJSONArray("tabs").getJSONObject(0).text("name"))
        assertTrue(calls.isEmpty())
    }

    @Test fun tabNameCanBeClearedAndAnAlreadyAppliedChangeIsIdempotent() {
        client.renameTab(tabEdit("  "))
        take("doc.get").reply(desktop(), null)
        val write = take("doc.set")
        assertEquals("", firstSpace(write.params).getJSONArray("tabs").getJSONObject(0).getString("name"))
        write.reply(null, null)
        assertEquals("workspaceUnavailable", events.last().text("reason"))
        val updated = write.params.put("version", 2)
        take("doc.get").reply(updated, null)
        client.renameTab(tabEdit(""))
        take("doc.get").reply(updated, null)
        assertEquals("workspaceSaved", events.last().text("type"))
        assertTrue(calls.isEmpty())
    }

    @Test fun tabRenameRejectsMissingMovedOrConcurrentlyRenamedTabs() {
        for (change in listOf("missing", "moved", "renamed")) {
            client.renameTab(tabEdit())
            take("doc.get").reply(desktop(), null)
            take("doc.set").reply(null, conflict())
            val next = desktop(2)
            val space = firstSpace(next)
            when (change) {
                "missing" -> space.put("tabs", JSONArray())
                "moved" -> space.put("id", "sp2")
                "renamed" -> space.getJSONArray("tabs").getJSONObject(0).put("name", "Desktop")
            }
            take("doc.get").reply(next, null)
            assertEquals("tabChanged", events.last().text("reason"))
            assertTrue(calls.isEmpty())
        }
    }

    @Test fun moveTabReordersVisibleSlotsAndPreservesHiddenTabsAndConflictCheck() {
        fun multi(version: Int = 1): JSONObject {
            val value = JSONObject("""{"spaces":[{"id":"sp1","name":"Lab","meta":{"desktop":"keep"},"tabs":[
                {"id":"tb1","name":"One","custom":42,"root":{"type":"row","id":"tb1","children":[{"type":"block","id":"p1","content":{"terminal":"t1"}}]}},
                {"id":"tbH","name":"Hidden","root":{"type":"row","id":"tbH","children":[{"type":"block","id":"pH","content":{"mod":"preview","props":{"private":"hidden"}}}]}},
                {"id":"tb2","name":"Two","root":{"type":"row","id":"tb2","children":[{"type":"block","id":"p2","content":{"terminal":"t2"}}]}},
                {"id":"tb3","name":"Three","root":{"type":"row","id":"tb3","children":[{"type":"block","id":"p3","content":{"terminal":"t3"}}]}}
            ]}],"extras":{"unknown":"preserve"}}""")
            return json("value" to value, "version" to version)
        }
        val order = JSONArray(listOf("tb1", "tb2", "tb3"))
        client.moveTab(json("request" to "m1", "space" to "sp1", "tabId" to "tb3", "toIndex" to 0, "expectedOrder" to order))
        take("doc.get").reply(multi(1), null)
        take("doc.set").reply(null, conflict())
        take("doc.get").reply(multi(2), null)
        val write = take("doc.set")
        val value = write.params.getJSONObject("value")
        assertEquals("preserve", value.getJSONObject("extras").getString("unknown"))
        val space = firstSpace(write.params)
        assertEquals("keep", space.getJSONObject("meta").getString("desktop"))
        val tabs = space.getJSONArray("tabs")
        val ids = (0 until tabs.length()).map { tabs.getJSONObject(it).getString("id") }
        assertEquals(listOf("tb3", "tbH", "tb1", "tb2"), ids)
        assertEquals("hidden", tabs.getJSONObject(1).getJSONObject("root")
            .getJSONArray("children").getJSONObject(0)
            .getJSONObject("content").getJSONObject("props").getString("private"))
        assertEquals(42, tabs.getJSONObject(2).getInt("custom"))
        write.reply(json("version" to 3), null)
        assertEquals("workspaceSaved", events.last().text("type"))
        take("doc.get").reply(write.params.put("version", 3), null)
        // Idempotent retry when already moved
        client.moveTab(json("request" to "m2", "space" to "sp1", "tabId" to "tb3", "toIndex" to 0, "expectedOrder" to order))
        take("doc.get").reply(write.params.put("version", 3), null)
        assertEquals("workspaceSaved", events.last().text("type"))
        assertTrue(calls.isEmpty())
    }

    @Test fun moveTabRejectsReadOnlyAndConcurrentReorderAndRepeatedConflict() {
        val ro = WorkspaceClient({ events.add(it) }) { method, params, reply ->
            calls.addLast(Call(method, params, reply))
        }.apply {
            readable = true
            writable = false
        }
        ro.moveTab(json("request" to "m0", "space" to "sp1", "tabId" to "tb2", "toIndex" to 0,
            "expectedOrder" to JSONArray(listOf("tb1", "tb2"))))
        assertEquals("workspaceUnavailable", events.last().text("reason"))
        assertTrue(calls.isEmpty())

        val doc = JSONObject("""{"spaces":[{"id":"sp1","name":"Lab","tabs":[
            {"id":"tb2","name":"Two","root":{"type":"row","id":"tb2","children":[{"type":"block","id":"p2","content":{"terminal":"t2"}}]}},
            {"id":"tb1","name":"One","root":{"type":"row","id":"tb1","children":[{"type":"block","id":"p1","content":{"terminal":"t1"}}]}},
            {"id":"tb3","name":"Three","root":{"type":"row","id":"tb3","children":[{"type":"block","id":"p3","content":{"terminal":"t3"}}]}}
        ]}]}""")
        client.moveTab(json("request" to "m3", "space" to "sp1", "tabId" to "tb1", "toIndex" to 2,
            "expectedOrder" to JSONArray(listOf("tb1", "tb2", "tb3"))))
        take("doc.get").reply(json("value" to doc, "version" to 5), null)
        assertEquals("workspaceChanged", events.last().text("reason"))
        assertTrue(calls.isEmpty())

        val freshRaw = """{"spaces":[{"id":"sp1","name":"Lab","tabs":[
            {"id":"tb1","name":"One","root":{"type":"row","id":"tb1","children":[{"type":"block","id":"p1","content":{"terminal":"t1"}}]}},
            {"id":"tb2","name":"Two","root":{"type":"row","id":"tb2","children":[{"type":"block","id":"p2","content":{"terminal":"t2"}}]}}
        ]}]}"""
        client.moveTab(json("request" to "m4", "space" to "sp1", "tabId" to "tb2", "toIndex" to 0,
            "expectedOrder" to JSONArray(listOf("tb1", "tb2"))))
        repeat(3) {
            take("doc.get").reply(json("value" to JSONObject(freshRaw), "version" to 10 + it), null)
            take("doc.set").reply(null, conflict())
        }
        assertEquals("workspaceChanged", events.last().text("reason"))
        assertTrue(calls.isEmpty())
    }

    @Test fun absentOrInvalidFieldsAndReadOnlyCoreCannotClearTabNames() {
        for (key in listOf("space", "tabId", "name", "previous")) {
            client.renameTab(tabEdit().put(key, JSONObject.NULL))
            client.renameTab(tabEdit().put(key, 0))
            client.renameTab(tabEdit().apply { remove(key) })
        }
        client.renameTab(tabEdit("First\nSecond"))
        client.writable = false
        client.renameTab(tabEdit(""))
        assertTrue(calls.isEmpty())
        assertTrue(events.all { it.text("type") == "error" && it.text("request") == "change" })
    }

    @Test fun readsSplitOrderButKeepsModPropsAndUnknownFieldsNative() {
        client.refresh()
        take("doc.get").reply(desktop(), null)
        val display = events.single().getJSONArray("spaces")
        val panes = display.getJSONObject(0).getJSONArray("tabs").getJSONObject(0).getJSONArray("panes")
        assertEquals(2, panes.length())
        assertEquals("t1", panes.getJSONObject(0).text("address"))
        assertEquals("Output", panes.getJSONObject(1).text("name"))
        assertFalse(display.toString().contains("hidden"))
        assertFalse(display.toString().contains("preserve"))
        assertFalse(display.toString().contains("/example"))
    }

    @Test fun incompleteOrUnreadableLayoutCannotLaunchOrReplaceTheDesktopDocument() {
        val invalid = listOf(null, json("version" to 0), json("version" to 3, "value" to JSONObject.NULL),
            json("version" to 1, "value" to JSONObject()),
            json("version" to 1, "value" to json("spaces" to JSONArray().put(json("id" to "sp1")))))
        for (result in invalid) {
            client.create(json("newWorkspace" to "Demo"), JSONObject())
            take("doc.get").reply(result, null)
            assertTrue(calls.isEmpty())
            assertEquals("error", events.last().text("type"))
        }
    }

    @Test fun newDocumentAndConflictRecoveryLaunchExactlyOneTerminal() {
        client.create(json("newWorkspace" to "From phone", "request" to "req"), JSONObject())
        val blank = json("value" to JSONObject.NULL, "version" to 0)
        take("doc.get").reply(blank, null)
        val launch = take("terminal.run")
        val labels = launch.params.getJSONObject("labels")
        assertTrue(launch.params.getBoolean("keep"))
        launch.reply(json("address" to "t5", "labels" to labels), null)
        take("doc.get").reply(blank, null)
        val first = take("doc.set")
        assertEquals(0, first.params.getInt("version"))
        first.reply(null, conflict())
        take("doc.get").reply(desktop(), null)
        val retry = take("doc.set")
        assertEquals(1, retry.params.getInt("version"))
        val data = retry.params.getJSONObject("value")
        assertEquals("preserve", data.getJSONObject("extras").text("unknown"))
        val spaces = data.getJSONArray("spaces")
        assertEquals(2, spaces.length())
        assertTrue(spaces.getJSONObject(0).toString().contains("hidden"))
        val added = spaces.getJSONObject(1)
        assertEquals("From phone", added.text("name"))
        assertEquals(labels.text("herdr.space"), added.text("id"))
        val tab = added.getJSONArray("tabs").getJSONObject(0)
        assertEquals(labels.text("herdr.tab"), tab.text("id"))
        assertEquals("t5", tab.getJSONObject("root").getJSONArray("children")
            .getJSONObject(0).getJSONObject("content").text("terminal"))
        retry.reply(json("version" to 2), null)
        take("doc.get").reply(json("version" to 2, "value" to data), null)
        assertTrue(calls.isEmpty())
        assertEquals(1, events.count { it.text("type") == "created" })
    }

    @Test fun conflictingRenameDoesNotReplaceSomeoneElsesNewName() {
        client.rename(json("space" to "sp1", "previous" to "Lab", "name" to "Phone"))
        take("doc.get").reply(desktop(), null)
        take("doc.set").reply(null, conflict())
        take("doc.get").reply(desktop(2, "Desktop"), null)
        assertTrue(calls.isEmpty())
        assertEquals("workspaceChanged", events.last().text("reason"))
    }

    @Test fun desktopAdoptionDoesNotDuplicateOrMoveAPane() {
        val layout = WorkspaceLayout(desktop())
        assertFalse(layout.addTerminal("sp1", "", "tb1", "t1"))
        assertThrows(IllegalArgumentException::class.java) { layout.addTerminal("sp1", "", "tb2", "t1") }
        assertThrows(IllegalArgumentException::class.java) { layout.addTerminal("sp2", "", "tb2", "t3") }
    }

    @Test fun lateReadsCannotUndoALayoutUpdate() {
        client.refresh()
        client.refresh()
        val previous = take("doc.get")
        take("doc.get").reply(desktop(3, "New"), null)
        previous.reply(desktop(2, "Old"), null)
        assertEquals("New", events.single().getJSONArray("spaces").getJSONObject(0).text("name"))
    }

    @Test fun legacyCoreAllowsStandaloneShellOnly() {
        client.readable = false
        client.writable = false
        client.refresh()
        client.create(json("newWorkspace" to "Workspace"), JSONObject())
        assertTrue(calls.isEmpty())
        client.create(JSONObject(), JSONObject())
        val run = take("terminal.run")
        assertFalse(run.params.has("labels"))
        run.reply(json("address" to "t1"), null)
        assertEquals("created", events.last().text("type"))
    }
}
