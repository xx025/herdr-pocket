package dev.pocket.console

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

class CoreClientTest {
    private val sent = ByteArrayOutputStream()
    private val events = mutableListOf<JSONObject>()
    private val output = mutableListOf<Pair<String, ByteArray>>()

    private fun client(bytes: ByteArray) = CoreClient(bytes.inputStream(), sent, { events.add(it) }) { tab, data -> output.add(tab to data) }

    private fun header(channel: Int, kind: Int, length: Int): ByteArray =
        ByteBuffer.allocate(9).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(channel).put(kind.toByte()).putInt(length).array()

    private fun frame(channel: Int, data: ByteArray) = header(channel, 0, data.size) + data

    private fun reply(id: Int, result: String) =
        frame(0, """{"id":$id,"result":$result}""".toByteArray())

    private fun subscription() = reply(2, """{"channel":7,"terminals":[]}""")

    @Test fun resumeRefreshCanRecoverWithoutResendingOrDroppingTheConnection() {
        val core = client(reply(2, """{"terminals":[]}"""))
        core.refresh()
        val written = sent.size()
        assertFalse(core.requestExpired(System.nanoTime() + 90_000_000_000L))
        core.readFrame()
        assertEquals("list", events.single().text("type"))
        assertFalse(core.requestExpired(System.nanoTime() + 130_000_000_000L))
        assertEquals(written, sent.size())
    }

    @Test fun newerListSupersedesAnUnansweredRefresh() {
        val core = client(reply(3, """{"terminals":[]}"""))
        core.refresh()
        core.refresh()
        core.readFrame()
        assertFalse(core.requestExpired(System.nanoTime() + 130_000_000_000L))
        assertEquals("list", events.single().text("type"))
    }

    @Test fun refreshCannotSilentlyDiscardAConcurrentCloseReview() {
        val hello = """{"id":1,"result":{"generation":1,"framed":true,"methods":["terminal.list","terminal.kill","doc.get"]}}"""
        val document = """{"version":0,"value":null}"""
        val core = client((hello + "\n").toByteArray() + reply(2, document) +
            reply(4, """{"terminals":[]}""") + reply(3, """{"terminals":[]}"""))
        core.handshake()
        core.prepareClose(json("request" to "review", "address" to "t1", "scope" to "pane"))
        core.readFrame()
        core.refresh()
        core.readFrame()
        assertFalse(core.requestExpired(System.nanoTime() + 60_000_000_000L))
        core.readFrame()
        val result = events.single { it.text("type") == "closeResult" }
        assertEquals("review", result.text("request"))
        assertEquals("closeUnavailable", result.text("reason"))
        assertFalse(sent.toString("UTF-8").contains("terminal.kill"))
    }

    @Test fun refreshGraceIsBoundedAndDoesNotDelaySubscriptionOrAttachTimeouts() {
        val now = System.nanoTime()
        val core = client(byteArrayOf())
        core.refresh()
        assertTrue(core.requestExpired(now + 130_000_000_000L))
        val subscription = client(byteArrayOf())
        subscription.subscribe()
        assertTrue(subscription.requestExpired(now + 60_000_000_000L))
        val attach = client(byteArrayOf())
        attach.attach("tab", "t1", 80, 24)
        assertTrue(attach.requestExpired(now + 60_000_000_000L))
    }

    @Test fun helloAcceptsBannerAndNegotiatesFramedProtocol() {
        val greeting = """{"id":1,"result":{"generation":1,"framed":true,"version":"0.1.23"}}"""
        val core = client("Welcome\n{banner}\n$greeting\n".toByteArray() + subscription())
        assertEquals("0.1.23", core.handshake())
        assertTrue(sent.toString("UTF-8").endsWith("\n"))
        val request = JSONObject(sent.toString("UTF-8"))
        assertEquals("hello", request.getString("method"))
        assertEquals(1, request.getJSONObject("params").getInt("generation"))
        assertTrue(request.getJSONObject("params").getBoolean("framed"))
        core.subscribe()
        core.readFrame()
        assertEquals("list", events.single().text("type"))
    }

    @Test fun incompatibleOrUnframedServerIsRejected() {
        for (result in listOf("""{"generation":2,"framed":true}""", """{"generation":1,"framed":false}""")) {
            val core = client("{\"id\":1,\"result\":$result}\n".toByteArray())
            assertThrows(IOException::class.java) { core.handshake() }
        }
    }

    @Test fun listOnlyExposesLiveTerminalDisplayFields() {
        val core = client(reply(2, """{"channel":7,"terminals":[
            {"state":"dead","address":"t1"},
            {"state":"live","address":"t2","name":"work","labels":{"where":"desk","other":"sensitive"},
             "foreground":{"name":"bash","argv":["sensitive"],"cwd":"/tmp"}}
        ]}"""))
        core.subscribe()
        core.readFrame()
        val list = events.single().getJSONArray("terminals")
        assertEquals(1, list.length())
        val terminal = list.getJSONObject(0)
        assertEquals("t2", terminal.text("address"))
        assertEquals("work", terminal.text("name"))
        assertEquals("bash", terminal.text("program"))
        assertEquals("desk", terminal.text("where"))
        assertFalse(terminal.toString().contains("sensitive"))
    }

    @Test fun eventsMaySpanFramesAndOnlyOneRefreshIsRequestedPerBatch() {
        val first = """{"method":"heartbeat"}
            |{"params":{"type":"size"}}
            |{"params":{"type":"doc"}}
            |{"params":{"type":"cre""".trimMargin()
        val last = "ated\"}}\n{\"params\":{\"type\":\"exit\"}}\n"
        val core = client(subscription() + frame(7, first.toByteArray()) + frame(7, last.toByteArray()))
        core.subscribe()
        core.readFrame()
        core.readFrame()
        assertEquals("list", events.single().text("type"))
        core.readFrame()
        assertEquals(listOf("list", "changed"), events.map { it.text("type") })
    }

    @Test fun summaryLimitsKindAndProgressToApplicableDisplayValues() {
        fun report(state: String, kind: String, progress: Any?) =
            summary(json("status" to json("state" to state, "kind" to kind, "progress" to progress)))
        for (kind in listOf("permission", "question", "auth")) {
            val status = report("blocked", kind, 0)
            assertEquals(kind, status.getString("statusKind"))
            assertEquals(0, status.getInt("progress"))
        }
        assertEquals(100, report("working", "auth", 100L).getInt("progress"))
        assertFalse(report("working", "auth", 99).has("statusKind"))
        assertFalse(report("blocked", "custom", 99).has("statusKind"))
        assertFalse(report("done", "question", 99).has("progress"))
        for (invalid in listOf(null, -1, 101, 1.5, "23", true, Long.MAX_VALUE)) {
            assertFalse(report("blocked", "permission", invalid).has("progress"))
        }
    }

    @Test fun agentTurnsDistinguishExplicitZeroFromOlderCoresWithoutReadMarkers() {
        val report = json("status" to json("state" to "done"), "created_ms" to 101L, "status_ms" to 203L)
        val old = summary(report)
        assertEquals(-1L, old.getLong("turn"))
        assertEquals(-1L, old.getLong("seen"))
        report.put("labels", json("herdr.seen" to "0", "secret" to "private"))
        val unseen = summary(report)
        assertEquals(-1L, unseen.getLong("turn"))
        assertEquals(0L, unseen.getLong("seen"))
        report.put("turn", 0)
        val seen = summary(report)
        assertEquals(0L, seen.getLong("turn"))
        assertEquals(0L, seen.getLong("seen"))
        assertEquals(101L, seen.getLong("createdMs"))
        assertEquals(203L, seen.getLong("statusMs"))
        assertFalse(seen.toString().contains("private"))
    }

    @Test fun splitFinishAndRemovalEventsIdentifyOnlyTheEndedTerminals() {
        val first = """{"method":"event","params":{"type":"fini"""
        val last = """shed","terminal":"t1","data":{"reason":"exited","exit_code":7}}}
            |{"method":"event","params":{"type":"lost","terminal":"t2"}}
            |{"method":"event","params":{"type":"removed","terminal":"other/t3","data":{"created_ms":321}}}
            |""".trimMargin()
        val core = client(subscription() + frame(7, first.toByteArray()) + frame(7, last.toByteArray()))
        core.subscribe()
        repeat(3) { core.readFrame() }
        assertEquals(listOf("list", "terminalGone", "terminalGone", "changed"), events.map { it.text("type") })
        val exits = events.filter { it.text("type") == "terminalGone" }
        assertEquals(listOf("t1", "other/t3"), exits.map { it.text("address") })
        assertEquals(listOf(0L, 321L), exits.map { it.optLong("createdMs") })
    }

    @Test fun closeIsFinalOnlyForExplicitExitOrKillAndNeverAStaleStream() {
        fun close(channel: Int, text: String): ByteArray {
            val bytes = text.toByteArray()
            return header(channel, 2, bytes.size) + bytes
        }
        val reasons = listOf("", "invalid", "holder_lost", "server_stop", "exited", "killed")
        for (reason in reasons) {
            val payload = if (reason.isEmpty() || reason == "invalid") reason else json("reason" to reason).toString()
            val core = client(reply(2, """{"channel":41}""") + reply(3, """{"channel":42}""") +
                close(41, """{"reason":"exited"}""") + close(42, payload) + close(42, payload))
            repeat(2) {
                core.attach("tab", "t1", 80, 30)
                core.readFrame()
            }
            events.clear()
            repeat(3) { core.readFrame() }
            assertEquals("ended", events.single().text("type"))
            assertEquals(reason in setOf("exited", "killed"), events.single().getBoolean("finished"))
        }
    }

    @Test fun missingFromListRequiresExplicitConfirmationBeforeClosingThePage() {
        val hello = """{"id":1,"result":{"generation":1,"framed":true,"methods":["terminal.get"]}}"""
        val core = client((hello + "\n").toByteArray() +
            reply(2, """{"address":"t1","state":"finished","keep":true,"reason":"holder_lost"}""") +
            reply(3, """{"address":"t2","state":"live"}""") +
            reply(4, """{"address":"t3","state":"finished","keep":true,"reason":"exited","created_ms":103}""") +
            frame(0, """{"id":5,"error":{"data":{"kind":"not_found"}}}""".toByteArray()) +
            frame(0, """{"id":6,"error":{"data":{"kind":"unavailable"}}}""".toByteArray()))
        core.handshake()
        for (index in 1..5) {
            core.checkTerminal("page$index", "t$index", "check$index", false)
            core.readFrame()
        }
        val gone = events.filter { it.optBoolean("gone") }
        assertEquals(listOf("page3", "page4"), gone.map { it.text("tab") })
        assertEquals(listOf(103L, 0L), gone.map { it.optLong("createdMs") })
        assertEquals((1..5).map { "check$it" }, events.map { it.text("request") })
        assertTrue(events.all { it.text("type") == "terminalChecked" })
    }

    @Test fun legacyAddressOnlyExitRequiresAFreshListThatCoversTheAddress() {
        val hello = """{"id":1,"result":{"generation":1,"framed":true,"methods":["terminal.list"]}}"""
        val empty = """{"terminals":[],"machines":[{"name":"peer","state":"connected"}]}"""
        val core = client((hello + "\n").toByteArray() +
            reply(2, """{"terminals":[{"address":"t1","state":"live"}]}""") +
            reply(3, empty) + reply(4, """{"terminals":[]}""") + reply(5, empty))
        core.handshake()
        core.checkTerminal("tab", "t1", "ordinary", false)
        for ((check, address) in listOf("live" to "t1", "local" to "t1", "offline" to "peer/t1",
            "online" to "peer/t1")) {
            core.checkTerminal("tab", address, check, true)
            core.readFrame()
        }
        assertEquals(listOf("ordinary", "live", "local", "offline", "online"), events.map { it.text("request") })
        assertEquals(listOf(false, false, true, false, true), events.map { it.optBoolean("gone") })
    }

    @Test fun attachDiscardsAMismatchedKnownGenerationBeforeTheStreamCanReachTheRenderer() {
        val core = client(
            reply(2, """{"channel":42,"terminal":{"address":"t1","created_ms":202}}""") +
                frame(42, "wrong pane".toByteArray()) +
                reply(3, """{"channel":43,"terminal":{"address":"t1","created_ms":202}}""") +
                frame(43, "new pane".toByteArray())
        )
        core.attach("old", "t1", 80, 30, createdMs = 102)
        sent.reset()
        core.readFrame()
        core.readFrame()
        core.input("old", "old input".toByteArray())
        assertArrayEquals(header(42, 2, 0), sent.toByteArray())
        assertEquals(listOf("error", "changed"), events.map { it.text("type") })
        assertEquals("sessionChanged", events.first().text("reason"))
        assertTrue(output.isEmpty())

        core.attach("new", "t1", 80, 30, createdMs = 202)
        core.readFrame()
        core.readFrame()
        assertEquals("attached", events.last().text("type"))
        assertEquals("new", output.single().first)
        assertArrayEquals("new pane".toByteArray(), output.single().second)
    }

    @Test fun resumeRequiresPositiveMatchingIdentityBeforeAcceptingData() {
        val core = client(reply(2, """{"channel":42}""") +
            frame(42, "missing".toByteArray()) +
            reply(3, """{"channel":43,"terminal":{"address":"t1","created_ms":0}}""") +
            frame(43, "unknown".toByteArray()) +
            reply(4, """{"channel":44,"terminal":{"address":"t1","created_ms":102}}""") +
            frame(44, "confirmed".toByteArray()))
        repeat(3) {
            core.attach("tab", "t1", 80, 30, createdMs = 102, resume = true)
            core.readFrame()
            core.readFrame()
        }
        assertEquals(listOf("error", "changed", "error", "changed", "attached"), events.map { it.text("type") })
        assertArrayEquals("confirmed".toByteArray(), output.single().second)
    }

    @Test fun mediaBindingUsesTheCurrentAckVerifiedChannelAndRejectsLateAttach() {
        val terminal = """{"address":"t1","created_ms":202}"""
        val core = client(reply(2, """{"channel":42,"terminal":$terminal}""") +
            reply(3, """{"channel":43,"terminal":$terminal}""") +
            header(43, 2, 0) + reply(4, """{"channel":44}"""))
        val first = MediaBinding("tab", "t1", 202, 3)
        val second = first.copy(generation = 5)
        core.attach("tab", "t1", 80, 30, createdMs = 202, generation = first.generation)
        assertFalse(core.mediaBindingIsLive(first))
        core.detach("tab")
        core.attach("tab", "t1", 80, 30, createdMs = 202, generation = second.generation)
        core.readFrame()
        assertTrue(events.isEmpty())
        assertFalse(core.mediaBindingIsLive(second))
        core.readFrame()
        assertFalse(core.mediaBindingIsLive(first))
        assertFalse(core.mediaBindingIsLive(second.copy(createdMs = 201)))
        assertTrue(core.mediaBindingIsLive(second))
        assertEquals("attached", events.single().text("type"))
        core.readFrame()
        assertFalse(core.mediaBindingIsLive(second))
        core.attach("tab", "t1", 80, 30, createdMs = 202, generation = 7)
        core.readFrame()
        assertEquals("attached", events.last().text("type"))
        assertFalse(core.mediaBindingIsLive(second.copy(generation = 7)))
    }

    @Test fun attachFailureUsesStructuredKindAndKeepsRetryForTemporaryErrors() {
        for (kind in listOf("finished", "not_found", "unavailable")) {
            events.clear()
            val err = json("id" to 2, "error" to json("message" to "finished", "data" to json("kind" to kind)))
            val core = client(frame(0, err.toString().toByteArray()))
            core.attach("tab", "t1", 80, 30)
            core.readFrame()
            val event = events.single()
            assertEquals("tab", event.text("tab"))
            assertEquals(if (kind == "unavailable") "error" else "ended", event.text("type"))
            assertEquals(kind != "unavailable", event.optBoolean("finished"))
        }
    }

    @Test fun newAndReattachedTerminalsReportTheirActualDisplayPalette() {
        val core = client(byteArrayOf())
        fun display(): JSONObject {
            val payload = sent.toByteArray()
            sent.reset()
            return JSONObject(String(payload, 9, payload.size - 9, Charsets.UTF_8))
                .getJSONObject("params").getJSONObject("display")
        }
        for (dark in listOf(false, true)) {
            core.create(json("dark" to dark))
            val launch = display()
            assertEquals(if (dark) "#101318" else "#ffffff", launch.text("bg"))
            assertEquals(if (dark) "#e3e5ea" else "#202124", launch.text("fg"))
            assertEquals(if (dark) "#a8c7fa" else "#0b57d0", launch.text("cursor"))
            core.attach("tab", "t1", 80, 30, dark)
            assertEquals(launch.toString(), display().toString())
        }
    }

    @Test fun terminalDataStaysBinaryAndCreditWaitsForRenderer() {
        val data = byteArrayOf(0, -1, 27, 91)
        val core = client(subscription() + reply(3, """{"channel":42}""") + frame(42, data))
        core.subscribe()
        core.readFrame()
        core.attach("tab", "t1", 80, 30)
        core.readFrame()
        assertEquals("attached", events.last().text("type"))
        sent.reset()
        core.readFrame()
        assertEquals("tab", output.single().first)
        assertArrayEquals(data, output.single().second)
        assertEquals(0, sent.size())
        core.acknowledge("tab", data.size)
        core.input("tab", data)
        core.resize("tab", 300, 40)
        core.focus("tab", true)
        core.detach("tab")
        core.input("tab", data)
        val expected = header(42, 1, 4) + byteArrayOf(4, 0, 0, 0) +
            frame(42, data) + header(42, 3, 4) + byteArrayOf(44, 1, 40, 0) +
            header(42, 4, 1) + byteArrayOf(1) + header(42, 2, 0)
        assertArrayEquals(expected, sent.toByteArray())
    }

    @Test fun terminalAndSubscriptionClosuresAreDistinct() {
        val core = client(subscription() + reply(3, """{"channel":42}""") +
            header(42, 2, 0) + header(7, 2, 0))
        core.subscribe()
        core.readFrame()
        core.attach("tab", "t1", 80, 30)
        core.readFrame()
        core.readFrame()
        assertEquals("ended", events.last().text("type"))
        assertEquals("tab", events.last().text("tab"))
        assertThrows(EOFException::class.java) { core.readFrame() }
    }

    @Test fun splitPaneStreamsKeepOutputFocusInputAndDetachIndependent() {
        val left = "left".toByteArray()
        val right = "right".toByteArray()
        val core = client(subscription() + reply(4, """{"channel":43}""") +
            reply(3, """{"channel":42}""") + frame(43, right) + frame(42, left) +
            frame(42, left) + frame(43, right))
        core.subscribe()
        core.readFrame()
        core.attach("pane-left", "t1", 40, 24)
        core.attach("pane-right", "t2", 42, 24)
        repeat(4) { core.readFrame() }
        assertEquals(listOf("pane-right", "pane-left"), output.map { it.first })
        assertArrayEquals(right, output[0].second)
        assertArrayEquals(left, output[1].second)

        sent.reset()
        core.focus("pane-left", false)
        core.focus("pane-right", true)
        core.input("pane-right", right)
        core.detach("pane-left")
        core.input("pane-left", left)
        repeat(2) { core.readFrame() }

        assertEquals(listOf("pane-right", "pane-left", "pane-right"), output.map { it.first })
        assertArrayEquals(right, output.last().second)
        assertArrayEquals(
            header(42, 4, 1) + byteArrayOf(0) + header(43, 4, 1) + byteArrayOf(1) +
                frame(43, right) + header(42, 2, 0),
            sent.toByteArray()
        )
    }

    @Test fun lateRunIsRecoveredByLabelWithoutReplayingTheCommandOrReportingItTwice() {
        val source = PipedInputStream(8192)
        val wire = PipedOutputStream(source)
        val core = CoreClient(source, sent, { events.add(it) }) { tab, data -> output.add(tab to data) }
        wire.write(("""{"id":1,"result":{"generation":1,"framed":true,"methods":["terminal.label"]}}""" + "\n").toByteArray())
        core.handshake()
        sent.reset()
        core.create(json("request" to "q1", "line" to "echo once"))
        val frame = sent.toByteArray()
        val launch = JSONObject(String(frame, 9, frame.size - 9, Charsets.UTF_8))
        val labels = launch.getJSONObject("params").getJSONObject("labels")
        assertTrue(labels.text("pocket.request").isNotEmpty())
        sent.reset()
        repeat(2) { assertFalse(core.requestExpired(System.nanoTime() + 60_000_000_000L)) }
        assertEquals(0, sent.size())
        assertEquals(listOf("createUnknown", "changed"), events.map { it.text("type") })
        core.refresh()
        val started = json("address" to "t7", "labels" to labels, "state" to "live")
        wire.write(reply(3, """{"terminals":[$started]}"""))
        wire.write(reply(2, started.toString()))
        repeat(2) { core.readFrame() }
        assertEquals(1, events.count { it.text("type") == "created" })
        assertEquals("q1", events.first { it.text("type") == "created" }.text("request"))
        assertFalse(events.toString().contains("pocket.request"))
        assertFalse(sent.toString("UTF-8").contains("terminal.run"))
    }

    @Test fun layoutEventsAndPinConfirmationUseOnlyRecognizedFields() {
        val greeting = """{"id":1,"result":{"generation":1,"framed":true,"methods":["doc.get","terminal.label"]}}"""
        val changes = """{"method":"event","params":{"type":"doc","data":{"name":"herdr-app","version":2}}}""" + "\n"
        val core = client((greeting + "\n").toByteArray() + subscription() +
            reply(3, """{"version":0,"value":null}""") + frame(7, changes.toByteArray()) +
            reply(4, """{"address":"t1","labels":{"herdr.pinned":"1","private":"hidden"}}"""))
        core.handshake()
        assertTrue(core.canPin)
        core.subscribe()
        repeat(3) { core.readFrame() }
        assertTrue(events.last().getBoolean("layout"))
        assertFalse(events[1].getBoolean("writable"))
        core.pin("t1", true)
        core.readFrame()
        assertTrue(events.first { it.text("type") == "pinResult" }.getBoolean("ok"))
        assertFalse(events.toString().contains("hidden"))
    }

    @Test fun malformedLengthsAreRejectedBeforeReadingPayload() {
        for (length in listOf(-1, 16 * 1024 * 1024 + 1)) {
            val core = client(header(7, 0, length))
            val error = assertThrows(IOException::class.java) { core.readFrame() }
            assertFalse(error is EOFException)
        }
    }
}
