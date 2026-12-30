package dev.pocket.console

import android.animation.ValueAnimator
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

/** Pure lifecycle state machine deciding when to cover the window and when the mark may fade in. */
internal class PrivacyCoverState {
    var enabled: Boolean = true
        private set
    var topResumed: Boolean = true
        private set
    var hasFocus: Boolean = false
        private set
    var paused: Boolean = false
        private set
    var stopped: Boolean = false
        private set
    var userLeft: Boolean = false
        private set
    var inMultiWindow: Boolean = false
        private set
    var recentsSignalAvailable: Boolean = true
        private set
    var recentsRequested: Boolean = false
        private set

    fun setEnabled(value: Boolean) {
        enabled = value
        // Only clear a stale pending signal while foregrounded; preserve active Recents transitions.
        if (topResumed && hasFocus && !paused && !stopped && !userLeft) {
            recentsRequested = false
        }
    }

    fun onStart() {
        stopped = false
    }

    fun onResume() {
        stopped = false
        paused = false
        userLeft = false
        recentsRequested = false
    }

    fun onPause() {
        paused = true
    }

    fun onStop() {
        stopped = true
    }

    fun onUserLeaveHint() {
        userLeft = true
    }

    fun onMultiWindowChanged(value: Boolean) {
        inMultiWindow = value
    }

    fun onRecentsSignalAvailable(available: Boolean) {
        recentsSignalAvailable = available
    }

    fun onCloseSystemDialogs(reason: String?) {
        if (reason == REASON_RECENT_APPS) recentsRequested = true
    }

    fun onTopResumedChanged(value: Boolean) {
        topResumed = value
        if (value) recentsRequested = false
    }

    fun onWindowFocusChanged(focused: Boolean) {
        val regained = focused && !hasFocus
        hasFocus = focused
        if (regained && topResumed && !paused && !stopped && !userLeft) {
            recentsRequested = false
        }
    }

    fun onUserInteraction() {
        if (topResumed && hasFocus && !paused && !stopped && !userLeft) {
            recentsRequested = false
        }
    }

    /** True on real leave, pause, stop, or armed Recents transition regardless of the user toggle. */
    val isBackgroundOrRecents: Boolean
        get() = stopped || paused || userLeft ||
            (recentsRequested && (!topResumed || !hasFocus)) ||
            (!recentsSignalAvailable && !topResumed && !inMultiWindow)

    val isCovered: Boolean
        get() = enabled && isBackgroundOrRecents

    /** True only while resting on a live Recents card before pause/stop/leave; never on background paths. */
    val canShowMark: Boolean
        get() = isCovered && recentsRequested && !paused && !stopped && !userLeft && !inMultiWindow

    companion object {
        const val REASON_RECENT_APPS = "recentapps"
    }
}

/**
 * Opaque privacy surface matching ActivityManager.TaskDescription background color. Coverage is
 * immediate and independent of animation. The centered Pocket mark is decorative only and fades in
 * after staying on a live Recents card long enough to avoid flashing during fast swipes to Home.
 */
@SuppressLint("ViewConstructor")
internal class PrivacyCoverView(context: Context) : FrameLayout(context) {
    private val mark = ImageView(context).apply {
        setImageResource(R.drawable.ic_mark)
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        alpha = 0f
        visibility = View.GONE
    }
    private var markScheduled = false
    private var markEligible = false
    private val revealMark = Runnable {
        markScheduled = false
        if (!markEligible || visibility != View.VISIBLE) return@Runnable
        mark.visibility = View.VISIBLE
        if (ValueAnimator.areAnimatorsEnabled()) {
            mark.animate().cancel()
            mark.animate().alpha(1f).setDuration(MARK_FADE_MS).start()
        } else {
            mark.alpha = 1f
        }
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

    fun setCovered(covered: Boolean, allowMark: Boolean) {
        val target = if (covered) View.VISIBLE else View.GONE
        if (visibility != target) visibility = target
        if (covered) bringToFront()

        val nextMarkEligible = covered && allowMark
        if (!nextMarkEligible) {
            markEligible = false
            cancelMark()
            return
        }
        markEligible = true
        if (!markScheduled && mark.visibility != View.VISIBLE) {
            markScheduled = true
            postDelayed(revealMark, MARK_REVEAL_DELAY_MS)
        }
    }

    fun cancelMark() {
        removeCallbacks(revealMark)
        markScheduled = false
        mark.animate().cancel()
        mark.alpha = 0f
        if (mark.visibility != View.GONE) mark.visibility = View.GONE
    }

    override fun onDetachedFromWindow() {
        cancelMark()
        super.onDetachedFromWindow()
    }

    companion object {
        const val MARK_REVEAL_DELAY_MS = 1_200L
        const val MARK_FADE_MS = 180L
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
