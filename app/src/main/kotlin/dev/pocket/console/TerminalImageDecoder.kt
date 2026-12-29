package dev.pocket.console

import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import java.nio.ByteBuffer

private const val MEDIA_BITMAP_LIMIT = 12 * 1024 * 1024
private const val MAX_GIF_FRAMES = 180

internal fun mediaImageSizeAllowed(width: Int, height: Int): Boolean =
    width in 1..4096 && height in 1..4096 && width.toLong() * height <= MEDIA_BITMAP_LIMIT / 4

internal fun imageBounds(image: TerminalMediaTarget.Image, bytes: ByteArray): BitmapFactory.Options {
    if (bytes.size !in 1..MEDIA_FILE_LIMIT) throw MediaFailure("mediaTooLarge")
    val bounds = BitmapFactory.Options().apply {
        inJustDecodeBounds = true
        inScaled = false
    }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val mime = if (image.format == "jpg") "image/jpeg" else "image/${image.format}"
    if (bounds.outMimeType != mime) throw MediaFailure("mediaUnsupportedFile")
    if (!mediaImageSizeAllowed(bounds.outWidth, bounds.outHeight)) throw MediaFailure("mediaTooLarge")
    return bounds
}

internal fun decodeImage(resources: Resources, image: TerminalMediaTarget.Image, bytes: ByteArray): Drawable {
    val bounds = imageBounds(image, bytes)
    val width = bounds.outWidth
    val height = bounds.outHeight
    val mime = bounds.outMimeType

    // Budget three ARGB canvases for composition. Larger GIFs retain a full-resolution still.
    if (mime == "image/gif" && canAnimateGif(bytes, width, height)) {
        val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
        val drawable = try {
            ImageDecoder.decodeDrawable(source) { decoder, info, _ ->
                if (info.mimeType != mime || info.size.width != width || info.size.height != height) {
                    throw MediaFailure("mediaUnsupportedFile")
                }
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } catch (_: ImageDecoder.DecodeException) {
            throw MediaFailure("mediaUnsupportedFile")
        }
        if (drawable is AnimatedImageDrawable) return drawable
        if (drawable is BitmapDrawable) return checkedBitmap(resources, drawable.bitmap)
        throw MediaFailure("mediaUnsupportedFile")
    }
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply {
        inScaled = false
        inPreferredConfig = Bitmap.Config.ARGB_8888
    }) ?: throw MediaFailure("mediaUnsupportedFile")
    return checkedBitmap(resources, bitmap)
}

private fun checkedBitmap(resources: Resources, bitmap: Bitmap): BitmapDrawable {
    if (!mediaImageSizeAllowed(bitmap.width, bitmap.height) || bitmap.allocationByteCount > MEDIA_BITMAP_LIMIT) {
        bitmap.recycle()
        throw MediaFailure("mediaTooLarge")
    }
    return BitmapDrawable(resources, bitmap).apply { isFilterBitmap = true }
}

// Walk block boundaries only. Compressed pixels and extension payloads may contain marker bytes.
internal fun canAnimateGif(bytes: ByteArray, width: Int, height: Int): Boolean {
    if (!mediaImageSizeAllowed(width, height) || width * height > MEDIA_BITMAP_LIMIT / 12) return false
    if (bytes.size !in 14..MEDIA_FILE_LIMIT) return false
    fun byte(at: Int) = bytes[at].toInt() and 255
    fun word(at: Int) = byte(at) + (byte(at + 1) shl 8)
    fun paletteSize(flags: Int) = if (flags and 128 == 0) 0 else 6 shl (flags and 7)
    if (word(6) != width || word(8) != height) return false
    var offset = 13 + paletteSize(byte(10))
    var frames = 0
    while (offset < bytes.size) {
        when (byte(offset++)) {
            0x3b -> return frames >= 2
            0x21 -> offset++ // extension label
            0x2c -> {
                if (++frames > MAX_GIF_FRAMES || offset + 9 > bytes.size) return false
                if (word(offset + 4) !in 1..width - word(offset) ||
                    word(offset + 6) !in 1..height - word(offset + 2)) return false
                offset += 9 + paletteSize(byte(offset + 8)) + 1 // descriptor, colors, LZW code size
            }
            else -> return false
        }
        while (offset < bytes.size) {
            val length = byte(offset++)
            if (length == 0) break
            offset += length
        }
    }
    return false
}
