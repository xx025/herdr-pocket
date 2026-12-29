package dev.pocket.console

import java.io.ByteArrayOutputStream
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TerminalImageDecoderTest {
    @Test fun countsFramesAcrossPalettesAndExtensions() {
        assertFalse(canAnimateGif(gif(1), 1, 1))
        assertTrue(canAnimateGif(gif(2), 1, 1))
        assertTrue(canAnimateGif(gif(180), 1, 1))
        assertFalse(canAnimateGif(gif(181), 1, 1))
    }

    @Test fun limitsCanvasAndFrameRectanglesBeforeAnimation() {
        assertTrue(canAnimateGif(gif(2, 1024, 1024), 1024, 1024))
        assertFalse(canAnimateGif(gif(2, 1024, 1025), 1024, 1025))
        assertFalse(canAnimateGif(gif(2, 1, 1), 2, 1))
        assertFalse(canAnimateGif(gif(2, left = 1), 1, 1))
    }

    @Test fun neverAnimatesTruncatedBlocks() {
        val bytes = gif(3)
        for (length in bytes.indices) assertFalse(canAnimateGif(bytes.copyOf(length), 1, 1))
    }

    private fun gif(frames: Int, width: Int = 1, height: Int = 1, left: Int = 0): ByteArray {
        val palette = byteArrayOf(0, 0, 0, -1, -1, -1)
        val stream = ByteArrayOutputStream()
        fun word(value: Int) {
            stream.write(value)
            stream.write(value shr 8)
        }
        stream.write("GIF89a".toByteArray())
        word(width)
        word(height)
        stream.write(byteArrayOf(-128, 0, 0))
        stream.write(palette)
        stream.write(byteArrayOf(0x21, -2, 3, 0x2c, 0x3b, 0x21, 0))
        repeat(frames) {
            stream.write(0x2c)
            word(left)
            word(0)
            word(1)
            word(1)
            stream.write(128)
            stream.write(palette)
            stream.write(byteArrayOf(2, 2, 0x44, 1, 0))
        }
        stream.write(0x3b)
        return stream.toByteArray()
    }
}
