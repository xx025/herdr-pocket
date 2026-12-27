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
