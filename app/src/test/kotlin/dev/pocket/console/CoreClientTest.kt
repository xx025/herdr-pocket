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
import java.util.Base64

class CoreClientTest {
    private val sent = ByteArrayOutputStream()
    private val events = mutableListOf<JSONObject>()

    private fun client(bytes: ByteArray) = CoreClient(bytes.inputStream(), sent) { events.add(it) }

    private fun header(channel: Int, kind: Int, length: Int): ByteArray =
        ByteBuffer.allocate(9).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(channel).put(kind.toByte()).putInt(length).array()

    private fun frame(channel: Int, data: ByteArray) = header(channel, 0, data.size) + data

    private fun reply(id: Int, result: String) =
        frame(0, """{"id":$id,"result":$result}""".toByteArray())

    private fun subscription() = reply(2, """{"channel":7,"terminals":[]}""")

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
        assertEquals("tab", events.last().text("tab"))
        assertArrayEquals(data, Base64.getDecoder().decode(events.last().text("base64")))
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

    @Test fun lateRunIsRecoveredByLabelWithoutReplayingTheCommandOrReportingItTwice() {
        val source = PipedInputStream(8192)
        val wire = PipedOutputStream(source)
        val core = CoreClient(source, sent) { events.add(it) }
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
