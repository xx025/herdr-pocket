package dev.pocket.console

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.widget.ImageView
import android.widget.Toast
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutorService
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

/** Dialogs live on main. SSH transfer/decode and channel cancellation run on network workers. */
internal class TerminalMediaUi(
    private val activity: Activity,
    private val network: ExecutorService,
    private val text: (Int) -> String
) {
    private val main = Handler(Looper.getMainLooper())
    private val loading = AtomicBoolean()

    private class Review(val current: () -> Boolean, val cancellation: MediaCancellation) {
        var dialog: AlertDialog? = null
        var imageView: ImageView? = null
        var bitmap: Bitmap? = null
    }

    private var review: Review? = null
    private val checkCurrent = object : Runnable {
        override fun run() {
            val active = review ?: return
            if (!active.current()) cancel()
            else main.postDelayed(this, 100)
        }
    }

    fun open(connection: Connection, target: TerminalMediaTarget, current: () -> Boolean) {
        if (!current() || !activity.hasWindowFocus()) {
            feedback(R.string.media_inactive)
            return
        }
        cancel()
        val active = Review(current, MediaCancellation { close ->
            try { network.execute(close) } catch (_: RejectedExecutionException) {
                // Activity shutdown closes the owning SSH session.
            }
        })
        review = active
        main.post(checkCurrent)
        val host = connection.host
        val destination = "${host.user}@${host.endpoint}"
        val dialog = AlertDialog.Builder(activity)
            .setTitle(text(if (target is TerminalMediaTarget.Image) R.string.media_image else R.string.media_link))
            .setMessage("$destination\n\n${target.text}")
            .setNegativeButton(text(R.string.media_cancel), null)
            .setPositiveButton(text(R.string.media_open)) { _, _ ->
                if (review !== active || !active.current()) return@setPositiveButton
                active.dialog?.setOnDismissListener(null)
                active.dialog = null
                when (target) {
                    is TerminalMediaTarget.Image -> load(active, connection, target)
                    is TerminalMediaTarget.Link -> {
                        cancel()
                        try {
                            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(target.text)).apply {
                                addCategory(Intent.CATEGORY_BROWSABLE)
                                selector = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_BROWSER)
                            })
                        } catch (_: RuntimeException) {
                            feedback(R.string.media_browser_failed)
                        }
                    }
                }
            }
            .create()
        show(active, dialog)
    }

    fun cancel() {
        val active = review ?: return
        review = null
        main.removeCallbacks(checkCurrent)
        active.cancellation.cancel()
        active.dialog?.setOnDismissListener(null)
        active.dialog?.dismiss()
        active.imageView?.setImageDrawable(null)
        active.bitmap?.recycle()
    }

    fun feedback(message: Int) {
        if (!activity.isFinishing && !activity.isDestroyed) {
            Toast.makeText(activity, text(message), Toast.LENGTH_SHORT).show()
        }
    }

    private fun load(active: Review, connection: Connection, image: TerminalMediaTarget.Image) {
        if (!loading.compareAndSet(false, true)) {
            cancel()
            feedback(R.string.media_busy)
            return
        }
        val timeout = Runnable {
            if (review === active && active.bitmap == null) {
                cancel()
                feedback(R.string.media_timeout)
            }
        }
        main.postDelayed(timeout, 15_000)
        show(active, AlertDialog.Builder(activity)
            .setTitle(text(R.string.media_image))
            .setMessage(text(R.string.media_loading))
            .setNegativeButton(text(R.string.media_cancel), null)
            .create())
        try {
            network.execute {
                var bitmap: Bitmap? = null
                var error = R.string.media_read_failed
                try {
                    if (!active.current()) throw CancellationException()
                    val bytes = connection.readMedia(image, active.cancellation)
                    active.cancellation.check()
                    if (!active.current()) throw CancellationException()
                    bitmap = decodeImage(image, bytes)
                } catch (_: CancellationException) {
                    error = R.string.media_inactive
                } catch (failure: MediaFailure) {
                    error = when (failure.key) {
                        "mediaInactive" -> R.string.media_inactive
                        "mediaTooLarge" -> R.string.media_too_large
                        "mediaUnsupportedFile" -> R.string.media_unsupported
                        else -> R.string.media_read_failed
                    }
                } catch (_: OutOfMemoryError) {
                    error = R.string.media_too_large
                } catch (_: Exception) {
                    // Includes remote status, protocol and transport errors.
                } finally {
                    main.post {
                        loading.set(false)
                        main.removeCallbacks(timeout)
                        val decoded = bitmap
                        if (review !== active || !active.current()) {
                            decoded?.recycle()
                            if (review === active) cancel()
                        } else if (decoded == null) {
                            cancel()
                            feedback(error)
                        } else {
                            preview(active, decoded)
                        }
                    }
                }
            }
        } catch (_: RejectedExecutionException) {
            loading.set(false)
            main.removeCallbacks(timeout)
            cancel()
        }
    }

    private fun preview(active: Review, bitmap: Bitmap) {
        active.dialog?.setOnDismissListener(null)
        active.dialog?.dismiss()
        active.bitmap = bitmap
        val view = ImageView(activity).apply {
            adjustViewBounds = true
            scaleType = ImageView.ScaleType.FIT_CENTER
            maxHeight = (resources.displayMetrics.heightPixels * 0.65).toInt()
            contentDescription = text(R.string.media_image)
            setImageBitmap(bitmap)
        }
        active.imageView = view
        show(active, AlertDialog.Builder(activity)
            .setTitle(text(R.string.media_image))
            .setView(view)
            .setPositiveButton(text(R.string.media_close), null)
            .create())
    }

    private fun show(active: Review, dialog: AlertDialog) {
        active.dialog = dialog
        dialog.setOnDismissListener { if (review === active && active.dialog === dialog) cancel() }
        dialog.show()
    }
}

private fun decodeImage(image: TerminalMediaTarget.Image, bytes: ByteArray): Bitmap {
    val bounds = BitmapFactory.Options().apply {
        inJustDecodeBounds = true
        inScaled = false
    }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val mime = if (image.format == "jpg") "image/jpeg" else "image/${image.format}"
    if (bounds.outMimeType != mime) throw MediaFailure("mediaUnsupportedFile")
    if (!mediaImageSizeAllowed(bounds.outWidth, bounds.outHeight)) throw MediaFailure("mediaTooLarge")
    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply {
        inScaled = false
        inPreferredConfig = Bitmap.Config.ARGB_8888
    }) ?: throw MediaFailure("mediaUnsupportedFile")
    if (!mediaImageSizeAllowed(decoded.width, decoded.height) || decoded.allocationByteCount > MEDIA_BITMAP_LIMIT) {
        decoded.recycle()
        throw MediaFailure("mediaTooLarge")
    }
    return decoded
}

private const val MEDIA_BITMAP_LIMIT = 12 * 1024 * 1024

internal fun mediaImageSizeAllowed(width: Int, height: Int): Boolean =
    width in 1..4096 && height in 1..4096 && width.toLong() * height <= MEDIA_BITMAP_LIMIT / 4
