package dev.pocket.console

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.math.roundToInt

/** SSH workers wait for their own result. The main thread only shows one challenge at a time. */
internal class LoginDialogs(
    private val activity: Activity, private val language: AppLanguage, private val dark: () -> Boolean
) {
    private class Question(val owner: String, host: Host, val challenge: Challenge) {
        val destination = "${host.user}@${host.address} · ${host.port}"
        val result = CompletableFuture<Array<String>?>()
    }

    private val main = Handler(Looper.getMainLooper())
    private val queue = ArrayDeque<Question>()
    private var visible: Dialog? = null
    private var stopped = false
    private var covered = false
    private var restoreKeyboardFor: Dialog? = null

    fun setCovered(covered: Boolean) {
        if (this.covered == covered) return
        this.covered = covered
        val dialog = visible ?: run {
            restoreKeyboardFor = null
            return
        }
        val window = dialog.window ?: return
        if (covered) {
            restoreKeyboardFor = if (PrivacyIme.isVisible(window)) dialog else null
            PrivacyIme.hide(window)
            window.decorView.visibility = View.INVISIBLE
        } else {
            window.decorView.visibility = View.VISIBLE
            val shouldRestore = restoreKeyboardFor === dialog
            restoreKeyboardFor = null
            if (shouldRestore) {
                window.decorView.post {
                    if (!this.covered && !stopped && visible === dialog) PrivacyIme.show(window)
                }
            }
        }
    }

    fun ask(owner: String, host: Host, challenge: Challenge, current: () -> Boolean): Array<String>? {
        val question = Question(owner, host, challenge)
        main.post {
            if (stopped || !current() || question.result.isDone) {
                question.result.complete(null)
            } else {
                queue.addLast(question)
                advance()
            }
        }
        try {
            return question.result.get(180, TimeUnit.SECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            return null
        } catch (_: TimeoutException) {
            throw UserError("loginTimeout")
        } finally {
            question.result.complete(null)
            main.post { remove(question) }
        }
    }

    fun cancel(owner: String) {
        queue.filter { it.owner == owner }.forEach {
            it.result.complete(null)
            remove(it)
        }
    }

    fun close() {
        stopped = true
        queue.forEach { it.result.complete(null) }
        queue.clear()
        visible?.dismiss()
        visible = null
        restoreKeyboardFor = null
    }

    private fun remove(question: Question) {
        val showing = queue.firstOrNull() === question
        queue.remove(question)
        if (showing) {
            visible?.dismiss()
            visible = null
            restoreKeyboardFor = null
        }
        advance()
    }

    private fun dp(value: Int) = (activity.resources.displayMetrics.density * value).roundToInt()

    private fun shape(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }

    private fun label(value: String, size: Int, color: Int) = TextView(activity).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        setPadding(0, dp(4), 0, dp(7))
        setLineSpacing(dp(2).toFloat(), 1f)
    }

    private fun action(title: String, color: Int, fill: Int) = Button(activity).apply {
        text = title
        isAllCaps = false
        setTextColor(color)
        textSize = 14f
        setPadding(dp(16), dp(6), dp(16), dp(6))
        minHeight = dp(46)
        background = shape(fill, 26)
    }

    private fun clean(value: String) = value
        .replace("\r\n", "\n").replace('\r', '\n')
        .replace(Regex("""[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]"""), "")
        .trim()

    private fun advance() {
        if (visible != null || stopped || activity.isFinishing) return
        val question = queue.firstOrNull() ?: return
        val challenge = question.challenge
        val strings = language.current
        val heading = when (challenge.kind) {
            Challenge.Kind.HOST_KEY -> strings["verifyFingerprint"]
            Challenge.Kind.INTERACTIVE -> strings["sshVerification"]
            Challenge.Kind.PASSWORD -> strings["sshPassword"]
            Challenge.Kind.PASSPHRASE -> strings["unlockKey"]
        }
        val night = dark()
        fun tone(day: String, dark: String) = Color.parseColor(if (night) dark else day)
        val foreground = tone("#1F1F1F", "#E3E3E3")
        val secondary = tone("#444746", "#C4C7C5")
        val accent = tone("#0B57D0", "#A8C7FA")
        val surface = tone("#F0F4F9", "#282A2C")
        val input = tone("#FFFFFF", "#181B20")
        val style = if (night) android.R.style.Theme_Material_Dialog_NoActionBar
            else android.R.style.Theme_Material_Light_Dialog_NoActionBar
        val dialog = Dialog(activity, style)
        visible = dialog
        dialog.setCanceledOnTouchOutside(false)
        dialog.setOnCancelListener { question.result.complete(null) }
        val window = requireNotNull(dialog.window)
        window.setBackgroundDrawable(shape(surface, 28))
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (covered) window.decorView.visibility = View.INVISIBLE
        val keyboard = if (challenge.prompts.isEmpty() || covered) WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN
            else WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or keyboard)
        restoreKeyboardFor = if (covered && challenge.prompts.isNotEmpty()) dialog else null

        val panel = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(16), dp(20), dp(16))
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        }
        panel.addView(label(heading, 19, foreground))
        panel.addView(label(clean(question.destination), 14, accent))
        if (challenge.kind == Challenge.Kind.HOST_KEY) {
            val instructions = strings["verifyFingerprintHint"].replace("{algorithm}", challenge.algorithm)
            panel.addView(label(instructions, 14, secondary))
        }
        if (challenge.details.isNotBlank()) panel.addView(label(clean(challenge.details), 14, secondary))
        challenge.fingerprint?.let {
            panel.addView(label(it, 14, foreground).apply {
                typeface = Typeface.MONOSPACE
                setTextIsSelectable(true)
                setPadding(dp(12), dp(14), dp(12), dp(14))
                background = shape(input, 14)
            })
        }

        val fields = challenge.prompts.mapIndexed { index, prompt ->
            val title = when (challenge.kind) {
                Challenge.Kind.PASSWORD -> strings["loginPassword"]
                Challenge.Kind.PASSPHRASE -> strings["keyPassphrase"]
                else -> clean(prompt.label).ifEmpty { strings["response"] }
            }
            val row = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }
            row.addView(label(title, 14, foreground).apply {
                setPadding(0, dp(12), 0, dp(7))
            }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            panel.addView(row)
            val textMode = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or
                (if (prompt.echo) InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD else InputType.TYPE_TEXT_VARIATION_PASSWORD)
            val field = EditText(activity).apply {
                setSingleLine(true)
                contentDescription = title
                inputType = textMode
                setTextColor(foreground)
                textSize = 16f
                isSaveEnabled = false
                val next = if (index == challenge.prompts.lastIndex) EditorInfo.IME_ACTION_DONE else EditorInfo.IME_ACTION_NEXT
                imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or next
                background = shape(input, 14)
                minHeight = dp(50)
                setPadding(dp(14), dp(10), dp(14), dp(10))
            }
            if (challenge.kind == Challenge.Kind.INTERACTIVE && prompt.numericCode) {
                // Suggest a number pad, retaining a text key listener for alphanumeric recovery codes.
                val digits = InputType.TYPE_CLASS_NUMBER or (if (prompt.echo) 0 else InputType.TYPE_NUMBER_VARIATION_PASSWORD)
                field.setRawInputType(digits)
                val toggle = action("ABC", accent, surface)
                toggle.setOnClickListener {
                    val useText = field.inputType == digits
                    field.setRawInputType(if (useText) textMode else digits)
                    toggle.text = if (useText) "123" else "ABC"
                    field.requestFocus()
                    val ime = activity.getSystemService(InputMethodManager::class.java)
                    ime.restartInput(field)
                    ime.showSoftInput(field, InputMethodManager.SHOW_IMPLICIT)
                }
                row.addView(toggle)
            }
            panel.addView(field, MATCH_PARENT, WRAP_CONTENT)
            field
        }
        val actions = object : LinearLayout(activity) {
            // Measure translated actions at the user's font scale, including after rotation.
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                val natural = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
                var needed = paddingLeft + paddingRight
                for (i in 0 until childCount) {
                    val child = getChildAt(i)
                    child.measure(natural, natural)
                    needed += child.measuredWidth
                }
                orientation = if (needed > MeasureSpec.getSize(widthMeasureSpec)) VERTICAL else HORIZONTAL
                super.onMeasure(widthMeasureSpec, heightMeasureSpec)
            }
        }.apply {
            setPadding(0, dp(16), 0, 0)
            gravity = Gravity.END
            addView(action(strings["cancel"], accent, surface).apply {
                setOnClickListener { question.result.complete(null) }
            })
        }
        val submit = action(if (challenge.fingerprint == null) strings["continueAction"] else strings["trustAndConnect"],
            tone("#FFFFFF", "#062E6F"), accent)
        submit.setOnClickListener {
            val answers = Array(fields.size) { fields[it].text.toString() }
            question.result.complete(answers)
        }
        actions.addView(submit)
        panel.addView(actions)
        dialog.setOnDismissListener { fields.forEach { it.text.clear() } }
        dialog.setContentView(ScrollView(activity).apply { addView(panel) })
        fields.lastOrNull()?.setOnEditorActionListener { _, id, _ ->
            if (id == EditorInfo.IME_ACTION_DONE) submit.performClick() else false
        }
        fields.firstOrNull()?.requestFocus()
        dialog.show()
        val available = activity.window.decorView.width - dp(40)
        window.setLayout(available.coerceIn(dp(240), dp(440)), WRAP_CONTENT)
    }
}
