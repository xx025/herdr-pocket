package dev.pocket.console

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TerminalCloseClientTest {
    private data class Call(val method: String, val params: JSONObject, val reply: CoreReply)
    private val calls = ArrayDeque<Call>()
    private val events = mutableListOf<JSONObject>()
    private val client = TerminalCloseClient({ events.add(it) }) { method, params, reply ->
        calls.addLast(Call(method, params, reply))
    }

    private fun take(method: String) = calls.removeFirst().also { assertEquals(method, it.method) }

    private fun target(address: String, parent: String = "", follows: Boolean = parent.isNotEmpty()) =
        json("address" to address, "pid" to 15, "created_ms" to 100L, "state" to "live",
            "parent" to parent, "die_with_parent" to follows, "name" to "shell",
            "foreground" to json("name" to "bash", "pid" to 17, "argv" to JSONArray().put("private")))

    private fun desktop(vararg addresses: String, mixed: Boolean = false): JSONObject {
        val blocks = JSONArray()
        for (address in addresses) blocks.put(json("type" to "block", "content" to json("terminal" to address)))
        if (mixed) blocks.put(json("type" to "block", "content" to json("mod" to "editor")))
        val tab = json("id" to "tb", "root" to json("type" to "row", "children" to blocks))
        val space = json("id" to "sp", "tabs" to JSONArray().put(tab))
        return json("version" to 2, "value" to json("spaces" to JSONArray().put(space)))
    }

    private fun begin(scope: String = "pane", id: String = "1", supported: Boolean = true) {
        client.prepare(json("address" to "t1", "createdMs" to 100L, "space" to "sp", "tabId" to "tb",
            "request" to id, "scope" to scope), supported)
    }

    private fun list(vararg terminals: JSONObject) {
        take("terminal.list").reply(json("terminals" to JSONArray(terminals.toList())), null)
    }

    private fun inspect(layout: JSONObject = desktop("t1", "t2"), vararg items: JSONObject) {
        take("doc.get").reply(layout, null)
        if (items.isEmpty()) list(target("t1"), target("t2")) else list(*items)
    }

    private fun preview() = events.last().also {
        assertEquals("closePreview", it.text("type"))
        assertFalse(it.toString().contains("private"))
        assertTrue(calls.isEmpty())
    }

    private fun result(reason: String): JSONObject {
        assertTrue(calls.isEmpty())
        val event = events.last { it.text("type") == "closeResult" }
        assertEquals(reason, event.text("reason"))
        return event
    }

    private fun kill(address: String, success: Boolean = true) {
        val request = take("terminal.kill")
        assertEquals(json("terminal" to address).toString(), request.params.toString())
        if (success) request.reply(target(address).put("state", "finished").put("reason", "killed"), null)
        else request.reply(null, json("message" to "failed"))
    }

    @Test fun cancelAndOldCoreCannotEndAnyProcess() {
        begin(supported = false)
        result("closeUnavailable")
        begin()
        val delayed = take("doc.get")
        client.cancel("1")
        delayed.reply(desktop("t1"), null)
        assertTrue(calls.isEmpty())
        begin()
        inspect()
        val accepted = preview()
        client.cancel("1")
        client.confirm(accepted)
        assertTrue(calls.isEmpty())
    }

    @Test fun paneConfirmationIsSingleUseAndNeverExpandsIntoTheSibling() {
        begin()
        inspect()
        val accepted = preview()
        assertEquals(1, accepted.getJSONArray("targets").length())
        assertFalse(accepted.getBoolean("whole"))
        client.confirm(accepted)
        client.confirm(accepted)
        inspect()
        kill("t1")
        client.confirm(accepted)
        assertEquals("""["t1"]""", result("").getJSONArray("ended").toString())
    }

    @Test fun aNewScopeOrAReplacedReviewRequiresANewConfirmation() {
        begin()
        inspect()
        val old = preview()
        begin("tab", "2")
        inspect()
        val replacement = preview()
        client.confirm(old)
        assertTrue(calls.isEmpty())
        client.confirm(replacement.put("scope", "pane"))
        result("closeChanged")
        begin()
        inspect()
        client.confirm(preview().put("token", "wrong"))
        result("closeChanged")
    }

    @Test fun changesToTheProcessTreeOrTheDesktopInvalidateConfirmation() {
        for (field in listOf("created_ms", "pid", "foreground", "member", "parent", "moved", "child")) {
            begin("tab")
            inspect()
            client.confirm(preview())
            val first = target("t1")
            val second = target("t2")
            when (field) {
                "member" -> inspect(desktop("t1", "t2", "t3"), first, second, target("t3"))
                "moved" -> inspect(desktop("t1"), first, second)
                "child" -> inspect(desktop("t1", "t2"), first, second, target("t3", "t1"))
                else -> {
                    if (field == "foreground") second.getJSONObject(field).put("pid", 31)
                    else second.put(field, if (field == "parent") "t8" else 71)
                    inspect(desktop("t1", "t2"), first, second)
                }
            }
            result("closeChanged")
        }
    }

    @Test fun siblingAndCrossTabDependenciesAndUnknownPanesAreProtected() {
        begin()
        inspect(desktop("t1", "t2"), target("t1"), target("t2", "t1"))
        result("closeLinked")
        begin()
        inspect(desktop("t1"), target("t1"), target("t3", "t1").put("labels", json("herdr.tab" to "elsewhere")))
        result("closeLinked")
        begin("tab")
        inspect(desktop("t1", "t2", mixed = true))
        result("closeMixed")
        begin()
        inspect(desktop("t1", mixed = true))
        assertTrue(preview().getBoolean("mixed"))
        assertFalse(preview().getBoolean("whole"))
    }

    @Test fun wholeTabChecksRemainingPanesAfterCascadingChildrenAndSkipsOutlivingTasks() {
        val first = target("t1")
        val independent = target("t8", "t2", false)
        fun read() = inspect(desktop("t1", "t2"), first, target("t2"), target("t3", "t2"),
            target("t4", "t3"), independent)
        begin("tab")
        read()
        val review = preview()
        assertTrue(review.getBoolean("last"))
        assertTrue(review.getBoolean("dependent"))
        assertEquals(4, review.getJSONArray("targets").length())
        assertFalse(review.toString().contains("t8"))
        client.confirm(review)
        read()
        kill("t2")
        list(first, target("t4", "t3"), independent)
        list(first, independent)
        inspect(desktop("t1"), first, independent)
        kill("t1")
        assertEquals(4, result("").getJSONArray("ended").length())
    }

    @Test fun partwayFailureOrChangedMembershipStopsWithoutReplayingAKill() {
        for (changed in listOf(true, false)) {
            begin("tab")
            inspect()
            client.confirm(preview())
            inspect()
            kill("t2")
            if (changed) inspect(desktop("t1", "t3"), target("t1"), target("t3"))
            else {
                inspect(desktop("t1", "t2"), target("t1"))
                kill("t1", false)
            }
            val partial = result(if (changed) "closeChanged" else "closeFailed")
            assertEquals("""["t2"]""", partial.getJSONArray("ended").toString())
        }
    }

    @Test fun delayedKillAndAConcurrentLayoutEventNeverTriggerAutomaticRetry() {
        begin()
        inspect()
        client.confirm(preview())
        take("doc.get").reply(desktop("t1", "t2"), null)
        client.layoutChanged()
        list(target("t1"), target("t2"))
        result("closeChanged")
        begin()
        inspect()
        client.confirm(preview())
        inspect()
        val sent = take("terminal.kill")
        sent.reply(null, null)
        sent.reply(target("t1").put("state", "finished"), null)
        result("closeUnknown")
    }
}
