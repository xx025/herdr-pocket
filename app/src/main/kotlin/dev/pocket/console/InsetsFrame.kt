package dev.pocket.console

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.FrameLayout
import org.json.JSONObject

/** Draw the page behind system bars and cutouts. Only the WebView is inset. */
@SuppressLint("ViewConstructor") // Created by PocketActivity with its IME callback, never inflated from XML.
@Suppress("DEPRECATION")
internal class InsetsFrame(activity: Activity, keyboardChanged: (Boolean) -> Unit) : FrameLayout(activity) {
    private val window = activity.window
    private val paint = Paint()
    private var topColor = Color.WHITE
    private var bottomColor = Color.WHITE
    private var headerHeight = 0
    private var footerHeight = 0

    init {
        setWillNotDraw(false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        window.navigationBarDividerColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= 29) {
            window.isStatusBarContrastEnforced = false
            window.isNavigationBarContrastEnforced = false
        }
        window.attributes = window.attributes.apply {
            layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30) {
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            } else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            setOnApplyWindowInsetsListener { _, insets ->
                val safe = insets.getInsets(WindowInsets.Type.systemBars() or
                    WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                setPadding(safe.left, safe.top, safe.right, safe.bottom)
                keyboardChanged(insets.isVisible(WindowInsets.Type.ime()))
                WindowInsets.CONSUMED
            }
        } else {
            setOnApplyWindowInsetsListener { _, insets ->
                val cutout = insets.displayCutout
                setPadding(
                    maxOf(insets.systemWindowInsetLeft, cutout?.safeInsetLeft ?: 0),
                    maxOf(insets.systemWindowInsetTop, cutout?.safeInsetTop ?: 0),
                    maxOf(insets.systemWindowInsetRight, cutout?.safeInsetRight ?: 0),
                    maxOf(insets.systemWindowInsetBottom, cutout?.safeInsetBottom ?: 0)
                )
                keyboardChanged(insets.systemWindowInsetBottom > insets.stableInsetBottom)
                insets.consumeSystemWindowInsets().consumeDisplayCutout()
            }
        }
    }

    fun update(defaultColor: Int, colors: JSONObject?) {
        fun color(key: String) = (colors?.optInt(key, defaultColor) ?: defaultColor) or Color.BLACK
        fun height(key: String) = ((colors?.optInt(key) ?: 0).coerceIn(0, 512) * resources.displayMetrics.density).toInt()
        topColor = color("top")
        bottomColor = color("bottom")
        headerHeight = height("headerHeight")
        footerHeight = height("footerHeight")
        setBackgroundColor(color("surface"))
        invalidate()
        val lightTop = Color.luminance(topColor) > 0.18f
        val lightBottom = Color.luminance(bottomColor) > 0.18f
        if (Build.VERSION.SDK_INT >= 30) {
            val top = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
            val bottom = WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            val appearance = (if (lightTop) top else 0) or (if (lightBottom) bottom else 0)
            val controller = window.insetsController ?: return
            if (controller.systemBarsAppearance and (top or bottom) != appearance) {
                controller.setSystemBarsAppearance(appearance, top or bottom)
            }
        } else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                (if (lightTop) View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR else 0) or
                (if (lightBottom) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        paint.color = topColor
        canvas.drawRect(0f, 0f, width.toFloat(), (paddingTop + headerHeight).toFloat(), paint)
        paint.color = bottomColor
        canvas.drawRect(0f, (height - paddingBottom - footerHeight).toFloat(), width.toFloat(), height.toFloat(), paint)
    }
}
