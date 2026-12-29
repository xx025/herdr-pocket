package dev.pocket.console

import org.junit.Assert.*
import org.junit.Test

class TerminalInlineImageTest {
    @Test fun inlineEventsEchoTheExactRequestAndAttachment() {
        val binding = MediaBinding("local-tab", "t2", 1_123, 7)
        val preview = InlineImagePreview(500, 800, "fake")
        val event = binding.inlineImageEvent(12, preview)
        assertEquals("inlineImage", event.getString("type"))
        assertEquals(binding, MediaBinding.from(event))
        assertEquals(12L, event.mediaInteger("request"))
        assertEquals("fake", event.getString("base64"))
        assertEquals(500, event.getInt("width"))
        assertEquals(800, event.getInt("height"))

        val failure = binding.inlineImageEvent(12, null)
        assertEquals(binding, MediaBinding.from(failure))
        assertEquals(12L, failure.mediaInteger("request"))
        for (field in listOf("base64", "width", "height", "target")) assertFalse(failure.has(field))
    }

    @Test fun dimensionsNeverUpscaleAndFitBothBounds() {
        assertEquals(64 to 40, inlineDimensions(64, 40))
        assertEquals(1024 to 512, inlineDimensions(4096, 2048))
        assertEquals(512 to 1024, inlineDimensions(2048, 4096))
        assertEquals(1000 to 1000, inlineDimensions(1700, 1700))
        assertEquals(1 to 1024, inlineDimensions(1, 4096))
        for (width in listOf(1, 97, 512, 1000, 1024, 1025, 2048, 4096)) {
            for (height in listOf(1, 113, 512, 1000, 1024, 1025, 2048, 4096)) {
                val (w, h) = inlineDimensions(width, height)
                assertTrue(w in 1..minOf(1024, width))
                assertTrue(h in 1..minOf(1024, height))
                assertTrue(w * h <= 1_000_000)
            }
        }
    }

    @Test fun pngBufferDoesNotReturnAnOversizedOrTruncatedPng() {
        val png = InlinePngBuffer(4)
        assertNull(png.content())
        png.write(1)
        png.write(byteArrayOf(0, 2, 3, 4), 1, 3)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), png.content())
        png.write(5)
        png.write(byteArrayOf(6))
        assertNull(png.content())
        png.reset()
        png.write(byteArrayOf(1, 2, 3, 4, 5))
        assertNull(png.content())
        png.reset()
        png.write(7)
        assertArrayEquals(byteArrayOf(7), png.content())
    }
}
