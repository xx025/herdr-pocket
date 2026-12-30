package dev.pocket.console

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.content.Intent
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.ImageView
import android.widget.TextView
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

    private class Review(
        val current: () -> Boolean,
        val cancellation: MediaCancellation,
        var inlineResult: ((InlineImagePreview?) -> Unit)?
    ) {
        var dialog: Dialog? = null
        var imageView: ImageView? = null
        val stopAnimation = Runnable {
            (imageView?.drawable as? AnimatedImageDrawable)?.stop()
        }
    }

    private var review: Review? = null
    private var covered = false

    fun setCovered(covered: Boolean) {
        this.covered = covered
        val window = review?.dialog?.window ?: return
        if (Build.VERSION.SDK_INT < 33) {
            if (covered) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        window.decorView.visibility = if (covered) View.INVISIBLE else View.VISIBLE
    }
    private val checkCurrent = object : Runnable {
        override fun run() {
            val active = review ?: return
            if (!active.current()) cancel()
            else main.postDelayed(this, 100)
        }
    }

    fun open(
        connection: Connection, target: TerminalMediaTarget,
        inlineResult: ((InlineImagePreview?) -> Unit)? = null, current: () -> Boolean
    ) {
        if (!current() || !activity.hasWindowFocus()) {
            feedback(R.string.media_inactive)
            inlineResult?.invoke(null)
            return
        }
        cancel()
        val cancellation = MediaCancellation { close ->
            try { network.execute(close) } catch (_: RejectedExecutionException) {
                // Activity shutdown closes the owning SSH session.
            }
        }
        val active = Review(current, cancellation, inlineResult)
        review = active
        main.post(checkCurrent)
        val host = connection.host
        val destination = "${host.user}@${host.endpoint}"
        val dialog = AlertDialog.Builder(activity)
            .setTitle(text(when {
                inlineResult != null -> R.string.media_inline_title
                target is TerminalMediaTarget.Image -> R.string.media_image
                else -> R.string.media_link
            }))
            .setMessage("$destination\n\n${target.text}")
            .setNegativeButton(text(R.string.media_cancel), null)
            .setPositiveButton(text(if (inlineResult != null) R.string.media_inline_insert else R.string.media_open)) { _, _ ->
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
        main.removeCallbacks(active.stopAnimation)
        val drawable = active.imageView?.drawable
        active.imageView?.setImageDrawable(null)
        active.imageView = null
        drawable?.releasePreview()
        active.dialog?.setOnDismissListener(null)
        active.dialog?.dismiss()
        active.dialog = null
        val reply = active.inlineResult
        active.inlineResult = null
        reply?.invoke(null)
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
            if (review === active && active.imageView == null) {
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
        val inline = active.inlineResult != null
        try {
            network.execute {
                var drawable: Drawable? = null
                var inlinePreview: InlineImagePreview? = null
                var error = R.string.media_read_failed
                try {
                    if (!active.current()) throw CancellationException()
                    val bytes = connection.readMedia(image, active.cancellation)
                    active.cancellation.check()
                    if (!active.current()) throw CancellationException()
                    if (inline) inlinePreview = decodeInlineImage(image, bytes, active.cancellation::check)
                    else drawable = decodeImage(activity.resources, image, bytes)
                    active.cancellation.check()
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
                        val decoded = drawable
                        if (review !== active || !active.current()) {
                            decoded?.releasePreview()
                            if (review === active) cancel()
                        } else if (inline && inlinePreview != null) {
                            val reply = active.inlineResult
                            active.inlineResult = null
                            cancel()
                            reply?.invoke(inlinePreview)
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

    private fun preview(active: Review, drawable: Drawable) {
        active.dialog?.setOnDismissListener(null)
        active.dialog?.dismiss()
        val dialog = Dialog(activity, android.R.style.Theme_Material_NoActionBar)
        dialog.setContentView(R.layout.terminal_image_preview)
        val title = text(R.string.media_image)
        dialog.requireViewById<TextView>(R.id.previewTitle).text = title
        val view = dialog.requireViewById<TerminalImageView>(R.id.previewImage)
        view.contentDescription = title
        view.setImageDrawable(drawable)
        active.imageView = view
        val zoomIn = text(R.string.media_zoom)
        val fit = text(R.string.media_fit)
        val zoom = dialog.requireViewById<Button>(R.id.previewZoom)
        zoom.text = zoomIn
        zoom.setOnClickListener { view.toggleZoom() }
        view.onZoomChanged = { zoomed -> zoom.text = if (zoomed) fit else zoomIn }
        dialog.requireViewById<Button>(R.id.previewClose).apply {
            text = text(R.string.media_close)
            setOnClickListener { dialog.dismiss() }
        }
        show(active, dialog)
        if (drawable is AnimatedImageDrawable) {
            drawable.start()
            main.postDelayed(active.stopAnimation, 30_000)
        }
    }

    private fun show(active: Review, dialog: Dialog) {
        active.dialog = dialog
        if (covered) {
            if (Build.VERSION.SDK_INT < 33) dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            dialog.window?.decorView?.visibility = View.INVISIBLE
        }
        dialog.setOnDismissListener { if (review === active && active.dialog === dialog) cancel() }
        dialog.show()
    }
}

private fun Drawable.releasePreview() {
    when (this) {
        is AnimatedImageDrawable -> stop()
        is BitmapDrawable -> bitmap.recycle()
    }
}
