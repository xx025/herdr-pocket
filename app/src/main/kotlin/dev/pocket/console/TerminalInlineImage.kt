package dev.pocket.console

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import java.io.OutputStream
import java.nio.ByteBuffer
import java.util.Base64
import kotlin.math.sqrt

internal const val INLINE_PNG_LIMIT = 256 * 1024
private const val INLINE_EDGE_LIMIT = 1024
private const val INLINE_PIXEL_LIMIT = 1_000_000

internal data class InlineImagePreview(val width: Int, val height: Int, val base64: String)

internal fun MediaBinding.inlineImageEvent(request: Long, preview: InlineImagePreview?) =
    json("type" to "inlineImage", "tab" to tab, "address" to address, "createdMs" to createdMs,
        "generation" to generation, "request" to request).apply {
        if (preview != null) {
            put("width", preview.width)
            put("height", preview.height)
            put("base64", preview.base64)
        }
    }

/** Keep inline data static and bounded. Larger or animated originals stay in native preview. */
internal fun decodeInlineImage(image: TerminalMediaTarget.Image, bytes: ByteArray, check: () -> Unit): InlineImagePreview {
    check()
    val bounds = imageBounds(image, bytes)
    val (width, height) = inlineDimensions(bounds.outWidth, bounds.outHeight)
    val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
    var bitmap = try {
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            if (info.mimeType != bounds.outMimeType || info.size.width != bounds.outWidth ||
                info.size.height != bounds.outHeight) throw MediaFailure("mediaUnsupportedFile")
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetSize(width, height)
        }
    } catch (_: ImageDecoder.DecodeException) {
        throw MediaFailure("mediaUnsupportedFile")
    }

    try {
        if (bitmap.width != width || bitmap.height != height || bitmap.allocationByteCount > 8 * INLINE_PIXEL_LIMIT) {
            throw MediaFailure("mediaTooLarge")
        }
        val png = InlinePngBuffer()
        repeat(6) { attempt ->
            check()
            png.reset()
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, png)) throw MediaFailure("mediaUnsupportedFile")
            check()
            val encoded = png.content()
            if (encoded != null) {
                return InlineImagePreview(bitmap.width, bitmap.height, Base64.getEncoder().encodeToString(encoded))
            }
            val nextWidth = (bitmap.width * 3 / 4).coerceAtLeast(1)
            val nextHeight = (bitmap.height * 3 / 4).coerceAtLeast(1)
            if (attempt == 5 || (bitmap.width == nextWidth && bitmap.height == nextHeight)) {
                throw MediaFailure("mediaTooLarge")
            }
            val previous = bitmap
            bitmap = Bitmap.createScaledBitmap(previous, nextWidth, nextHeight, true)
            previous.recycle()
        }
        throw MediaFailure("mediaTooLarge")
    } finally {
        bitmap.recycle()
    }
}

internal fun inlineDimensions(width: Int, height: Int): Pair<Int, Int> {
    require(width > 0 && height > 0)
    val scale = minOf(1.0, INLINE_EDGE_LIMIT.toDouble() / maxOf(width, height),
        sqrt(INLINE_PIXEL_LIMIT.toDouble() / (width.toLong() * height)))
    return (width * scale).toInt().coerceAtLeast(1) to (height * scale).toInt().coerceAtLeast(1)
}

/** Discard overflow without allocating a larger buffer or touching disk. */
internal class InlinePngBuffer(limit: Int = INLINE_PNG_LIMIT) : OutputStream() {
    private val bytes = ByteArray(limit)
    private var used = 0
    private var overflowed = false

    override fun write(b: Int) {
        if (reserve(1)) bytes[used++] = b.toByte()
    }

    override fun write(b: ByteArray, off: Int, len: Int) {
        if (!reserve(len)) return
        b.copyInto(bytes, used, off, off + len)
        used += len
    }

    private fun reserve(count: Int): Boolean {
        if (count > bytes.size - used) overflowed = true
        return !overflowed
    }

    fun content(): ByteArray? = if (overflowed || used == 0) null else bytes.copyOf(used)

    fun reset() {
        used = 0
        overflowed = false
    }
}
