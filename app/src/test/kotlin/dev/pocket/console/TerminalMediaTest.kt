package dev.pocket.console

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class TerminalMediaTest {
    private val image = TerminalMediaTarget.Image("/tmp/一 张.png", "png")

    @Test fun targetsAreLiteralAbsoluteImagesOrExplicitHttps() {
        assertEquals(image, TerminalMediaTarget.parse("image", image.text))
        assertEquals("jpg", (TerminalMediaTarget.parse("image", "/tmp/sample.JPEG") as TerminalMediaTarget.Image).format)
        for (bad in listOf("file:///tmp/a.png", "~/a.png", "/tmp/../a.png", "/tmp//a.png",
            "/tmp/a.svg", "/tmp/a\n.png", "/tmp/a\u202e.png", "/tmp/\uD800.png", "/tmp/" + "雪".repeat(400) + ".png")) {
            assertNull(bad, TerminalMediaTarget.parse("image", bad))
        }
        val link = "https://example.test/a?x=1#preview"
        assertEquals(TerminalMediaTarget.Link(link), TerminalMediaTarget.parse("link", link))
        for (bad in listOf("http://example.test", "intent://example.test", "//example.test",
            "https:///path", "https://user@example.test", "https://example.test/a%0A",
            "https://example.test/a%5C", "https://example.test:99999")) {
            assertNull(bad, TerminalMediaTarget.parse("link", bad))
        }
    }

    @Test fun focusIsScopedToConnectionAndCannotReviveAnOldConsent() {
        val focus = TerminalMediaFocus()
        val a = Any()
        val b = Any()
        val binding = MediaBinding("tab", "t1", 123, 3)
        focus.update(a, "tab", 3, active = true)
        val ticket = checkNotNull(focus.capture(a, binding))
        assertNull(focus.capture(b, binding))
        assertNull(focus.capture(a, binding.copy(generation = 2)))
        focus.update(a, "tab", 2, active = false)
        assertTrue(focus.owns(ticket))
        focus.update(b, "tab", 3, active = true)
        focus.update(a, "tab", 3, active = true)
        assertFalse(focus.owns(ticket))
        assertNotNull(focus.capture(a, binding))
        focus.update(a, "tab", 3, active = false)
        assertNull(focus.capture(a, binding))
    }

    @Test fun bindingRequiresPositiveIntegerTimestampAndGeneration() {
        val pair = json("tab" to "tab", "address" to "t1", "createdMs" to 123, "generation" to 3)
        assertEquals(MediaBinding("tab", "t1", 123, 3), MediaBinding.from(pair))
        for (bad in listOf(0, -1, 3.0, "3", 9_007_199_254_740_992L)) {
            assertNull(MediaBinding.from(pair.put("generation", bad)))
        }
    }

    @Test fun readsOnlyOneHandleAndRequiresFstatBeforeData() {
        val out = ByteArrayOutputStream()
        val bytes = byteArrayOf(5, 7, 11)
        val replies = version() + attrs(1, 3) + handle() + attrs(3, 3) +
            packet(103) { writeInt(4); writeInt(3); write(bytes) } + status(5, 1) + status(6, 0)
        assertArrayEquals(bytes, fetch(replies, out))
        val packets = split(out.toByteArray())
        assertEquals(listOf(1, 7, 3, 8, 5, 5, 4), packets.map { it.readUnsignedByte() })
        assertEquals(3, packets[0].readInt())
        assertEquals(1, packets[1].readInt())
        assertEquals(image.text, packets[1].literal())
        assertEquals(2, packets[2].readInt())
        assertEquals(image.text, packets[2].literal())
        assertEquals(1, packets[2].readInt())
        assertEquals(0, packets[2].readInt())
        assertEquals(3, packets[3].readInt())
        assertEquals("h", packets[3].literal())
        assertEquals(4, packets[4].readInt())
        assertEquals("h", packets[4].literal())
        assertEquals(0L, packets[4].readLong())
        assertEquals(3, packets[4].readInt())
        assertEquals(5, packets[5].readInt())
        assertEquals("h", packets[5].literal())
        assertEquals(3L, packets[5].readLong())
        assertEquals(1, packets[5].readInt())
    }

    @Test fun rejectsNonregularOverlimitAndRacedHandlesBeforeReading() {
        for ((replies, count) in listOf(
            attrs(1, 3, 0xA000) to 2,
            attrs(1, MEDIA_FILE_LIMIT.toLong() + 1) to 2,
            (attrs(1, 3) + handle() + attrs(3, 3, 0x4000)) to 4,
            (attrs(1, 3) + handle() + attrs(3, 4)) to 4,
            attrs(9, 3) to 2
        )) {
            val sent = ByteArrayOutputStream()
            assertThrows(MediaFailure::class.java) { fetch(version() + replies, sent) }
            assertEquals(count, split(sent.toByteArray()).size)
        }
    }

    @Test fun rejectsOversizedRepliesAndBytesBeyondTheDeclaredFile() {
        val header = ByteArrayOutputStream().apply { DataOutputStream(this).writeInt(Int.MAX_VALUE) }.toByteArray()
        assertThrows(MediaFailure::class.java) { fetch(header) }
        val replies = version() + attrs(1, 1) + handle() + attrs(3, 1) +
            packet(103) { writeInt(4); writeInt(1); writeByte(5) } +
            packet(103) { writeInt(5); writeInt(1); writeByte(6) }
        assertThrows(MediaFailure::class.java) { fetch(replies) }
    }

    @Test fun cancellationIsSingleUseAndClosesCurrentOrLateChannel() {
        var closes = 0
        val guard = MediaCancellation { it() }
        guard.bind { closes++ }
        guard.cancel()
        guard.cancel()
        assertThrows(CancellationException::class.java) { guard.check() }
        guard.bind { closes++ }
        assertEquals(2, closes)
        val out = ByteArrayOutputStream()
        assertThrows(CancellationException::class.java) {
            TerminalMediaSftp(ByteArrayInputStream(version()), out, guard::check).read(image)
        }
        assertEquals(0, out.size())
    }

    @Test fun imageBoundRejectsUnknownDimensionsAndExcessiveAllocation() {
        assertTrue(mediaImageSizeAllowed(4096, 768))
        assertFalse(mediaImageSizeAllowed(4096, 769))
        assertFalse(mediaImageSizeAllowed(1, 4097))
        assertFalse(mediaImageSizeAllowed(Int.MAX_VALUE, Int.MAX_VALUE))
        assertFalse(mediaImageSizeAllowed(-1, 64))
    }

    private fun fetch(replies: ByteArray, sent: ByteArrayOutputStream = ByteArrayOutputStream()) =
        TerminalMediaSftp(replies.inputStream(), sent) {}.read(image)

    private fun version() = packet(2) { writeInt(3) }
    private fun attrs(id: Int, size: Long, mode: Int = 0x8000) = packet(105) {
        writeInt(id); writeInt(5); writeLong(size); writeInt(mode or 0x180)
    }

    private fun handle() = packet(102) { writeInt(2); writeInt(1); writeByte('h'.code) }
    private fun status(id: Int, code: Int) = packet(101) { writeInt(id); writeInt(code) }

    private fun packet(type: Int, body: DataOutputStream.() -> Unit): ByteArray {
        val payload = ByteArrayOutputStream()
        DataOutputStream(payload).apply { writeByte(type); body() }
        return ByteArrayOutputStream().apply {
            DataOutputStream(this).writeInt(payload.size())
            payload.writeTo(this)
        }.toByteArray()
    }

    private fun split(bytes: ByteArray): List<DataInputStream> {
        val input = DataInputStream(bytes.inputStream())
        val result = mutableListOf<DataInputStream>()
        while (input.available() > 0) {
            result.add(DataInputStream(ByteArray(input.readInt()).also(input::readFully).inputStream()))
        }
        return result
    }

    private fun DataInputStream.literal() = ByteArray(readInt()).also(::readFully).toString(Charsets.UTF_8)
}
