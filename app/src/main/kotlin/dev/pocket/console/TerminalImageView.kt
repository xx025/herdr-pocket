package dev.pocket.console

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Matrix
import android.util.AttributeSet
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.widget.ImageView

internal class TerminalImageView(context: Context, attrs: AttributeSet) : ImageView(context, attrs) {
    var onZoomChanged: (Boolean) -> Unit = {}
    private var zoomed = false
    private var transform: PreviewTransform? = null
    private val matrixBuffer = Matrix()
    private val pinch = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean {
            transform?.pinch(detector.scaleFactor, detector.focusX, detector.focusY)
            applyTransform()
            return true
        }
    }).apply { isQuickScaleEnabled = false }

    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(event: MotionEvent) = true

        override fun onDoubleTap(event: MotionEvent): Boolean {
            toggleZoom(event.x, event.y)
            return true
        }

        override fun onScroll(start: MotionEvent?, event: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
            transform?.pan(-distanceX, -distanceY)
            applyTransform()
            return true
        }
    }).apply { setIsLongpressEnabled(false) }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val image = drawable ?: return
        if (w <= 0 || h <= 0 || image.intrinsicWidth <= 0 || image.intrinsicHeight <= 0) return
        transform = PreviewTransform(w, h, image.intrinsicWidth, image.intrinsicHeight)
        applyTransform()
    }

    fun toggleZoom(x: Float = width / 2f, y: Float = height / 2f) {
        transform?.toggle(x, y)
        applyTransform()
    }

    private fun applyTransform() {
        val state = transform ?: return
        matrixBuffer.setScale(state.scale, state.scale)
        matrixBuffer.postTranslate(state.x, state.y)
        imageMatrix = matrixBuffer
        if (zoomed != state.zoomed) {
            zoomed = state.zoomed
            onZoomChanged(zoomed)
        }
    }

    @SuppressLint("ClickableViewAccessibility") // The adjacent zoom button exposes the same action to TalkBack.
    override fun onTouchEvent(event: MotionEvent): Boolean {
        pinch.onTouchEvent(event)
        gestures.onTouchEvent(event)
        return true
    }
}
