package dev.pocket.console

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PreviewTransformTest {
    @Test fun longScreenshotCanBeReadFromTopToBottomAndReset() {
        val image = PreviewTransform(360, 640, 720, 4096)
        assertEquals(640f / 4096, image.scale, 0.001f)
        image.toggle(180f, 160f)
        assertEquals(1f, image.scale, 0.001f)
        assertEquals(-180f, image.x, 0.001f)
        assertEquals(-864f, image.y, 0.001f)
        image.pan(9999f, 9999f)
        assertEquals(0f, image.x, 0f)
        assertEquals(0f, image.y, 0f)
        image.pan(-9999f, -9999f)
        assertEquals(-360f, image.x, 0f)
        assertEquals(-3456f, image.y, 0f)
        image.toggle(0f, 0f)
        assertFalse(image.zoomed)
        assertEquals(123.75f, image.x, 0.001f)
        assertEquals(0f, image.y, 0.001f)
    }

    @Test fun wideShotKeepsTheShortAxisCenteredAndPinchAnchorStable() {
        val image = PreviewTransform(400, 600, 800, 200)
        image.pinch(2f, 300f, 250f)
        assertTrue(image.zoomed)
        assertEquals(-300f, image.x, 0.001f)
        assertEquals(200f, image.y, 0.001f)
        image.pan(80f, 90f)
        assertEquals(-220f, image.x, 0.001f)
        assertEquals(200f, image.y, 0.001f)
    }

    @Test fun repeatedPinchesRespectBothLimits() {
        val image = PreviewTransform(400, 600, 800, 1200)
        repeat(40) { image.pinch(2f, 200f, 300f) }
        assertEquals(4f, image.scale, 0f)
        image.pinch(Float.NaN, 0f, 0f)
        assertEquals(4f, image.scale, 0f)
        repeat(40) { image.pinch(.5f, 100f, 150f) }
        assertEquals(.5f, image.scale, 0f)
        assertEquals(0f, image.x, 0f)
        assertEquals(0f, image.y, 0f)
    }
}
