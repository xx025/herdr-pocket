package dev.pocket.console

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.Window
import android.view.WindowInsets
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
import android.widget.ImageView

/** Pure lifecycle policy deciding when the live privacy cover should obscure the activity window. */
internal object PrivacyCoverPolicy {
    fun shouldShow(
        topResumed: Boolean,
        paused: Boolean,
        stopped: Boolean,
        userLeft: Boolean,
        inMultiWindow: Boolean
    ): Boolean {
        if (stopped || paused || userLeft) return true
        return !topResumed && !inMultiWindow
    }
}

/** Opaque, theme-matched privacy overlay showing the centered Pocket mark without taking focus. */
@SuppressLint("ViewConstructor")
internal class PrivacyCoverView(context: Context) : FrameLayout(context) {
    private val mark = ImageView(context).apply {
        setImageResource(R.drawable.ic_mark)
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    init {
        val size = (96f * resources.displayMetrics.density).toInt()
        addView(mark, LayoutParams(size, size, Gravity.CENTER))
        isClickable = true
        isFocusable = false
        isFocusableInTouchMode = false
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        visibility = View.GONE
        updateTheme(false)
    }

    fun updateTheme(dark: Boolean) {
        val surface = Color.parseColor(if (dark) "#343A43" else "#F0F4F9")
        val tint = Color.parseColor(if (dark) "#E8EAED" else "#1F1F1F")
        setBackgroundColor(surface)
        mark.setColorFilter(tint)
    }

    fun setCovered(covered: Boolean) {
        val target = if (covered) View.VISIBLE else View.GONE
        if (visibility != target) visibility = target
        if (covered) bringToFront()
    }
}

/** Shared window IME helpers for hiding and restoring the keyboard across the privacy cover. */
internal object PrivacyIme {
    @Suppress("DEPRECATION")
    fun isVisible(window: Window): Boolean {
        val insets = window.decorView.rootWindowInsets ?: return false
        return if (Build.VERSION.SDK_INT >= 30) {
            insets.isVisible(WindowInsets.Type.ime())
        } else {
            insets.systemWindowInsetBottom > insets.stableInsetBottom
        }
    }

    fun hide(window: Window) {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.hide(WindowInsets.Type.ime())
        }
        val token = window.currentFocus?.windowToken ?: window.decorView.windowToken
        window.context.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(token, 0)
    }

    fun show(window: Window, fallback: View? = null) {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.show(WindowInsets.Type.ime())
        } else {
            val target = window.currentFocus ?: fallback ?: return
            window.context.getSystemService(InputMethodManager::class.java)
                ?.showSoftInput(target, InputMethodManager.SHOW_IMPLICIT)
        }
    }
}
