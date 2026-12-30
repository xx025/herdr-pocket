package dev.pocket.console

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import com.jcraft.jsch.JSchException
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.roundToInt

class PocketActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private val control = Executors.newSingleThreadExecutor()
    private val network = Executors.newCachedThreadPool()
    private val mediaFocus = TerminalMediaFocus()
    @Volatile private var mediaForegroundEpoch = 0L
    private val media by lazy {
        TerminalMediaUi(this, network) { resource ->
            val configuration = Configuration().apply { setLocale(language.current.locale) }
            createConfigurationContext(configuration).getString(resource)
        }
    }
    private class Active(val owner: String, val connection: Connection, val auto: Boolean) {
        var online = false
        var connected = false
        var networkId: Long? = null
    }
    private val sessions = ConcurrentHashMap<String, Active>()
    private val reconnectPolicy = ReconnectPolicy()
    private val networkPolicy = NetworkMonitorPolicy()
    // Main owns all login transitions. Only the control executor reads profiles.
    private class Login(val auto: Boolean) {
        var timer: Runnable? = null
        var preparing = false
    }
    private val pending = mutableMapOf<String, Login>()
    private val closing = mutableSetOf<String>()
    private val invalidating = ConcurrentHashMap<String, Any>()
    private val intentRevisions = ConcurrentHashMap<String, AtomicLong>()
    private val touchedHosts = mutableSetOf<String>()
    private var startupRestoreDone = false
    private var stabilizing = false
    private var connectivity: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private val networkSwitchTask = Runnable { handleNetworkSwitch() }
    @Volatile private var appForeground = false

    private lateinit var background: BackgroundSsh
    private lateinit var dialogs: LoginDialogs
    private lateinit var language: AppLanguage
    private lateinit var vault: Vault
    private lateinit var web: WebView
    private lateinit var frame: InsetsFrame
    private var fileLabel: String? = null
    private var pasteDialog: AlertDialog? = null
    @Volatile private var stopped = false
    private var dark = false
    private var keyboardVisible = false
    // Only the control executor may read or update these flags.
    private var profilesLoaded = false
    private var startupRestoreLoaded = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        vault = Vault(applicationContext)
        language = AppLanguage(this)
        dialogs = LoginDialogs(this, language) { dark }
        background = BackgroundSsh(this, language, ::deliver, ::wakeRetries) {
            // Publish the final count once so a foreground disconnect-all cannot restart the service.
            val targets = (sessions.keys + pending.keys + reconnectPolicy.exhaustedIds()).distinct()
            targets.forEach { disconnect(it, update = false, forceEvent = true, persist = false) }
            persistClearBatch(targets)
            updateConnections()
        }
        frame = InsetsFrame(this, ::keyboardChanged)
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        web = WebView(this)
        frame.addView(web, FrameLayout.LayoutParams(-1, -1))
        setContentView(frame)
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        setBars(isNight())
        web.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        web.overScrollMode = View.OVER_SCROLL_NEVER
        web.settings.apply {
            // Allow the 9px terminal font to be compensated before WebView zoom.
            minimumFontSize = 1
            minimumLogicalFontSize = 1
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            blockNetworkLoads = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_NO_CACHE
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
        }
        web.webViewClient = LocalAssets()
        web.addJavascriptInterface(Bridge(), "Pocket")
        web.loadUrl(ORIGIN + "index.html")
        registerNetworkCallback()
    }

    private fun registerNetworkCallback() {
        val manager = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (!stopped) networkChanged(networkPolicy.onAvailable(network.networkHandle))
            }

            override fun onLost(network: Network) {
                if (!stopped) networkChanged(networkPolicy.onLost(network.networkHandle))
            }
        }
        try {
            manager.registerDefaultNetworkCallback(callback, main)
            connectivity = manager
            networkCallback = callback
        } catch (_: RuntimeException) {
            // Restricted environments may deny network callbacks; keep manual reconnect working.
        }
    }

    private fun networkChanged(event: NetworkMonitorPolicy.Event) {
        if (event == NetworkMonitorPolicy.Event.UNCHANGED) return
        if (event == NetworkMonitorPolicy.Event.INITIAL && pending.isEmpty()) return
        stabilizing = true
        main.removeCallbacks(networkSwitchTask)
        main.postDelayed(networkSwitchTask, NetworkMonitorPolicy.STABILIZE_MS)
    }

    private fun handleNetworkSwitch() {
        stabilizing = false
        if (stopped) return
        val current = networkPolicy.snapshotNetworkId()
        val stale = sessions.filterValues {
            !it.connection.isClosed && (current == null || it.networkId != current)
        }
        val manualAuth = sessions.filterValues { !it.auto && !it.connected }.keys +
            pending.filterValues { !it.auto }.keys
        val targets = reconnectPolicy.prepareNetworkSwitch(stale.keys + pending.keys - manualAuth, manualAuth)
        for (id in targets) {
            if (invalidating.containsKey(id)) continue
            val old = sessions.remove(id)
            if (old != null) {
                closeWithBarrier(id, old)
                deliver(hostEvent(id, json("type" to "disconnected", "reason" to "sshDisconnected",
                    "willReconnect" to true)))
            }
            queueRetry(id)
        }
        updateConnections()
    }

    private fun closeWithBarrier(id: String, old: Active) {
        dialogs.cancel(old.owner)
        closing.add(id)
        network.execute {
            try {
                old.connection.close()
            } finally {
                main.post {
                    // A second switch or a user action may have replaced the request during close.
                    closing.remove(id)
                    startPending(id)
                }
            }
        }
    }

    private fun keyboardChanged(visible: Boolean) {
        if (keyboardVisible && !visible) {
            main.post {
                if (!keyboardVisible && web.hasWindowFocus()) deliver(json("type" to "keyboardHidden"))
            }
        }
        keyboardVisible = visible
    }

    /** Reject navigations and resolve the app UI exclusively from packaged files. */
    private inner class LocalAssets : WebViewClient() {
        private val pathPattern = Regex("""/(vendor/)?[A-Za-z0-9_-]+\.(html|css|js|ttf|txt|md)""")

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            val uri = request.url
            val path = uri.path.orEmpty()
            if (uri.toString().startsWith(ORIGIN) && (pathPattern.matches(path) || path == "/herdr-pocket.svg")) {
                val type = when (path.substringAfterLast('.')) {
                    "html" -> "text/html"
                    "js" -> "application/javascript"
                    "css" -> "text/css"
                    "svg" -> "image/svg+xml"
                    "ttf" -> "font/ttf"
                    else -> "text/plain"
                }
                try {
                    val file = assets.open(path.drop(1))
                    return WebResourceResponse(type, if (type == "font/ttf") null else "UTF-8", file)
                } catch (_: IOException) {
                    // A missing local asset must never fall back to a network load.
                }
            }
            return WebResourceResponse("text/plain", "UTF-8", 404, "Not found", null, ByteArrayInputStream(ByteArray(0)))
        }
    }

    private fun isNight() =
        resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    private fun setBars(night: Boolean, colors: JSONObject? = null) {
        dark = night
        val color = Color.parseColor(if (night) "#202124" else "#FFFFFF")
        frame.update(color, colors)
        web.setBackgroundColor(color)
        window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(color))
        updateTaskDescription(night)
    }

    private fun updateTaskDescription(night: Boolean) {
        if (Build.VERSION.SDK_INT < 33) return
        val bg = Color.parseColor(if (night) "#343A43" else "#F0F4F9")
        setTaskDescription(
            android.app.ActivityManager.TaskDescription.Builder()
                .setLabel(applicationInfo.loadLabel(packageManager).toString())
                .setIcon(R.mipmap.ic_launcher)
                .setBackgroundColor(bg)
                .setPrimaryColor(bg)
                .build()
        )
    }

    override fun onConfigurationChanged(configuration: Configuration) {
        super.onConfigurationChanged(configuration)
        val zoom = (configuration.fontScale * 100).roundToInt()
        if (web.settings.textZoom != zoom) web.settings.textZoom = zoom
        send(json("type" to "system", "night" to isNight()))
    }

    override fun onResume() {
        super.onResume()
        appForeground = true
        connectivity?.let { manager ->
            try {
                networkChanged(networkPolicy.snapshot(manager.activeNetwork?.networkHandle))
            } catch (_: SecurityException) {
                // Keep using callback state if the snapshot is unavailable.
            }
        }
        background.resume()
        sessions.values.forEach { active -> network.execute(active.connection::checkLogin) }
        send(json("type" to "resume", "night" to isNight()))
        wakeRetries()
        restoreExhaustedOnResume()
    }

    override fun onPause() {
        appForeground = false
        mediaForegroundEpoch++
        media.cancel()
        send(json("type" to "pause"))
        background.pause()
        super.onPause()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == BackgroundSsh.PERMISSION) {
            background.permissionResult(results.firstOrNull() == PackageManager.PERMISSION_GRANTED)
        }
    }

    @Deprecated("WebView navigation handles back on supported versions")
    override fun onBackPressed() {
        web.evaluateJavascript("window.pocketBack && window.pocketBack()") { handled ->
            if (handled != "true") moveTaskToBack(true)
        }
    }

    override fun onDestroy() {
        stopped = true
        media.cancel()
        main.removeCallbacks(networkSwitchTask)
        networkCallback?.let { cb ->
            try { connectivity?.unregisterNetworkCallback(cb) } catch (_: RuntimeException) {}
        }
        networkCallback = null
        connectivity = null
        pending.keys.toList().forEach { cancelPending(it) }
        background.close()
        dialogs.close()
        pasteDialog?.dismiss()
        control.shutdown()
        sessions.values.forEach { network.execute(it.connection::close) }
        sessions.clear()
        network.shutdown()
        web.removeJavascriptInterface("Pocket")
        frame.removeView(web)
        web.destroy()
        super.onDestroy()
    }

    private fun send(event: JSONObject) {
        main.post { deliver(event) }
    }

    private fun deliver(event: JSONObject) {
        if (stopped) return
        val payload = event.toString().replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
        web.evaluateJavascript("window.pocketEvent && window.pocketEvent($payload)", null)
    }

    private fun hostEvent(id: String, event: JSONObject) =
        json("type" to "host", "id" to id, "event" to event)

    private sealed class HostQueueItem(val id: String, val owner: String)
    private class DataBatch(id: String, owner: String, val tab: String, initial: ByteArray) : HostQueueItem(id, owner) {
        val bytes = ByteArrayOutputStream().apply { write(initial) }
    }
    private class ControlEvent(id: String, owner: String, val event: JSONObject) : HostQueueItem(id, owner)

    private val queueLock = Any()
    private val hostQueue = ArrayDeque<HostQueueItem>()
    private var flushScheduled = false
    private val flushRunnable = Runnable { drainHostQueue() }

    private fun scheduleFlush() {
        if (!flushScheduled) {
            flushScheduled = true
            main.post(flushRunnable)
        }
    }

    private fun drainHostQueue() {
        // Leave a turn for Android input and rendering even if several terminals
        // are producing output together.
        val batch = synchronized(queueLock) {
            List(minOf(8, hostQueue.size)) { hostQueue.removeFirst() }
        }
        for (item in batch) {
            if (stopped) return
            val active = sessions[item.id]
            if (active == null || active.owner != item.owner || invalidating.containsKey(item.id)) continue
            when (item) {
                is DataBatch -> {
                    val encoded = Base64.getEncoder().encodeToString(item.bytes.toByteArray())
                    deliver(hostEvent(item.id, json("type" to "data", "tab" to item.tab, "base64" to encoded)))
                }
                is ControlEvent -> {
                    val event = item.event
                    when (event.text("type")) {
                        "authenticating", "connected" -> {
                            active.online = true
                            updateConnections()
                            if (event.text("type") == "authenticating") continue
                            active.connected = true
                            val nonInteractive = event.optBoolean("nonInteractiveKey")
                            touchedHosts.add(item.id)
                            reconnectPolicy.recordConnected(item.id, nonInteractive)
                            persistIntent(item.id, nonInteractive)
                        }
                        "disconnected" -> {
                            sessions.remove(item.id, active)
                            dialogs.cancel(item.owner)
                            val decision = reconnectPolicy.nextDecision(
                                item.id, event.text("reason"), mayRetry, networkPolicy.hasNetwork
                            )
                            if (decision is ReconnectPolicy.RetryDecision.Stop && !reconnectPolicy.isExhausted(item.id)) {
                                touchedHosts.add(item.id)
                                persistIntent(item.id, false)
                            }
                            if (active.auto) event.put("auto", true)
                            if (reconnectPolicy.isExhausted(item.id)) event.put("resumeEligible", true)
                            event.put("willReconnect", decision !is ReconnectPolicy.RetryDecision.Stop)
                            deliver(hostEvent(item.id, event))
                            when (decision) {
                                is ReconnectPolicy.RetryDecision.RetryAfter -> queueRetry(item.id, decision.delayMs)
                                ReconnectPolicy.RetryDecision.WaitForNetwork,
                                ReconnectPolicy.RetryDecision.WaitForForeground -> queueRetry(item.id)
                                ReconnectPolicy.RetryDecision.Stop -> Unit
                            }
                            updateConnections()
                            continue
                        }
                    }
                    deliver(hostEvent(item.id, event))
                }
            }
        }
        synchronized(queueLock) {
            if (hostQueue.isEmpty() || stopped) {
                flushScheduled = false
            } else {
                main.post(flushRunnable)
            }
        }
    }

    private fun fromTerminal(id: String, owner: String, tab: String, bytes: ByteArray) {
        synchronized(queueLock) {
            val tail = hostQueue.lastOrNull()
            if (tail is DataBatch && tail.id == id && tail.owner == owner && tail.tab == tab &&
                bytes.size <= 32 * 1024 - tail.bytes.size()
            ) {
                tail.bytes.write(bytes)
            } else {
                hostQueue.addLast(DataBatch(id, owner, tab, bytes))
            }
            scheduleFlush()
        }
    }

    private fun fromHost(id: String, owner: String, event: JSONObject) {
        synchronized(queueLock) {
            hostQueue.addLast(ControlEvent(id, owner, event))
            scheduleFlush()
        }
    }

    private fun updateConnections() {
        val recovering = pending.values.any { it.auto } ||
            sessions.any { (id, active) -> !active.online && reconnectPolicy.isEligible(id) }
        background.connections(sessions.values.count { it.online }, recovering)
    }

    private fun snapshot(action: String, id: String = "") {
        val data = vault.snapshot()
        profilesLoaded = true
        send(json("type" to "snapshot", "action" to action, "id" to id,
            "data" to data, "night" to isNight()))
    }

    private fun problem(key: String) = send(json("type" to "error", "reason" to key))

    private fun onControl(job: () -> Unit) {
        if (stopped) return
        try {
            control.execute {
                try {
                    if (!stopped) job()
                } catch (e: UserError) {
                    problem(e.key)
                } catch (_: IllegalArgumentException) {
                    problem("invalidInput")
                } catch (_: IllegalStateException) {
                    problem("storageError")
                } catch (_: JSchException) {
                    problem("unsupportedKey")
                } catch (_: Exception) {
                    problem("operationFailed")
                } catch (_: LinkageError) {
                    problem("componentUnavailable")
                }
            }
        } catch (_: RejectedExecutionException) {
            // The activity has already closed.
        }
    }

    private inner class Bridge {
        @JavascriptInterface fun language(): String = language.current.payload

        @JavascriptInterface fun post(message: String) {
            if (message.length <= 1024 * 1024) onControl { handle(JSONObject(message)) }
        }
    }

    private fun handle(data: JSONObject) {
        val operation = data.text("op")
        if (!profilesLoaded && operation != "init" && operation != "theme") {
            throw UserError("storageError")
        }
        val id = data.text("id")
        val label = data.text("label").trim()
        when (operation) {
            "init" -> {
                snapshot("init")
                val saved = if (!startupRestoreLoaded) {
                    startupRestoreLoaded = true
                    try { vault.reconnectHosts() } catch (_: Exception) { emptySet() }
                } else null
                main.post {
                    background.refresh()
                    if (saved != null) restoreStartupHosts(saved)
                }
            }
            "language" -> {
                language.select(id)
                send(json("type" to "language"))
                main.post { background.refresh() }
            }
            "background" -> main.post { background.select(data.optBoolean("enabled")) }
            "notificationSettings" -> main.post { background.notificationSettings() }
            "theme" -> main.post { if (!stopped) setBars(data.optBoolean("dark"), data.optJSONObject("colors")) }
            "save" -> {
                val host = Host(data.getJSONObject("host"))
                vault.saveHost(host)
                invalidateLogin(host.id)
                snapshot(if (data.optBoolean("connect")) "saveConnect" else "save", host.id)
            }
            "remove" -> {
                vault.deleteHost(id)
                invalidateLogin(id)
                snapshot("remove", id)
            }
            "forget" -> {
                val target = vault.host(id)
                vault.snapshot().optJSONArray("hosts")?.let { list ->
                    for (i in 0 until list.length()) {
                        val hostId = list.optJSONObject(i)?.text("id") ?: continue
                        val candidate = try { vault.host(hostId) } catch (_: Exception) { continue }
                        if (candidate.endpoint == target.endpoint) {
                            invalidateLogin(hostId)
                        }
                    }
                }
                vault.forgetPin(target)
                snapshot("forget", id)
            }
            "openTerminalMedia" -> openTerminalMedia(id, data)
            "focus", "detach" -> sessions[id]?.connection?.let { connection ->
                mediaFocus.update(connection, data.text("tab"), data.mediaInteger("generation"),
                    operation == "focus" && data.optBoolean("active"))
                connection.command(data)
            }
            "connect" -> main.post { connect(id) }
            "disconnect" -> invalidateLogin(id, clearVault = true)
            "generate" -> saveKey(label, Identities.generate())
            "chooseKey" -> main.post { if (!stopped) chooseKey(label) }
            "pasteKey" -> main.post { if (!stopped) pasteKey(label) }
            "deleteKey" -> {
                vault.deleteKey(id)
                snapshot("deleteKey", id)
            }
            "copySelection", "readClipboard" -> main.post {
                if (!stopped && web.hasWindowFocus()) clipboard(operation, data)
            }
            "copyKey" -> {
                val key = vault.publicKey(id)
                main.post {
                    if (!stopped) {
                        getSystemService(ClipboardManager::class.java)
                            .setPrimaryClip(ClipData.newPlainText(language.current["publicKey"], key))
                        send(json("type" to "copied"))
                    }
                }
            }
            "keyboard" -> main.post {
                if (!stopped) {
                    web.requestFocus()
                    getSystemService(InputMethodManager::class.java).showSoftInput(web, InputMethodManager.SHOW_IMPLICIT)
                }
            }
            else -> sessions[id]?.connection?.command(data)
        }
    }

    private fun openTerminalMedia(id: String, data: JSONObject) {
        val epoch = mediaForegroundEpoch
        if (!appForeground) return
        val connection = sessions[id]?.connection
        val binding = MediaBinding.from(data)
        val ticket = if (connection != null && binding != null) mediaFocus.capture(connection, binding) else null
        if (connection == null || binding == null || ticket == null || !connection.mediaBindingIsLive(binding)) {
            main.post { if (appForeground && !stopped) media.feedback(R.string.media_inactive) }
            return
        }
        val current = {
            appForeground && !stopped && epoch == mediaForegroundEpoch && sessions[id]?.connection === connection &&
                mediaFocus.owns(ticket) && connection.mediaBindingIsLive(binding)
        }
        val request = data.mediaInteger("request")
        val inlineResult: ((InlineImagePreview?) -> Unit)? = request?.let { token ->
            { preview -> if (current()) deliver(hostEvent(id, binding.inlineImageEvent(token, preview))) }
        }
        val target = TerminalMediaTarget.parse(data.text("kind"), data.opt("target") as? String ?: "")
        if (target == null || (data.has("request") && (request == null || target !is TerminalMediaTarget.Image))) {
            main.post {
                if (current()) {
                    media.feedback(R.string.media_invalid_target)
                    inlineResult?.invoke(null)
                }
            }
            return
        }
        main.post {
            if (current()) media.open(connection, target, inlineResult, current)
        }
    }

    private fun clipboard(operation: String, data: JSONObject) {
        val clipboard = getSystemService(ClipboardManager::class.java)
        try {
            if (operation == "copySelection") {
                val text = data.text("text")
                if (text.length > 131072) return problem("clipboardTooLarge")
                if (text.isNotEmpty()) {
                    clipboard.setPrimaryClip(ClipData.newPlainText(language.current["terminal"], text))
                    deliver(json("type" to "selectionCopied"))
                }
            } else {
                val clip = clipboard.primaryClip
                val text = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text
                if (text.isNullOrEmpty()) return problem("clipboardEmpty")
                if (text.length > 65536) return problem("clipboardTooLarge")
                deliver(json("type" to "clipboard", "request" to data.text("request"), "text" to text.toString()))
            }
        } catch (_: RuntimeException) {
            problem("clipboardUnavailable")
        }
    }

    private fun bumpIntentRevision(id: String): Long =
        intentRevisions.computeIfAbsent(id) { AtomicLong() }.incrementAndGet()

    private fun clearReconnectStorage(ids: Collection<String>) {
        if (ids.isEmpty()) return
        try {
            vault.removeReconnectHosts(ids)
        } catch (e: UserError) {
            problem(e.key)
        } catch (_: Exception) {
            problem("storageWriteFailed")
        }
    }

    private fun persistIntent(id: String, enabled: Boolean) {
        if (!enabled) {
            persistClearBatch(listOf(id))
            return
        }
        val revision = bumpIntentRevision(id)
        onControl {
            if (intentRevisions[id]?.get() != revision) return@onControl
            vault.addReconnectHost(id)
        }
    }

    private fun persistClearBatch(ids: Collection<String>) {
        if (ids.isEmpty()) return
        val revisions = ids.distinct().associateWith { bumpIntentRevision(it) }
        try {
            control.execute {
                val active = revisions.filter { (id, rev) -> intentRevisions[id]?.get() == rev }.keys
                clearReconnectStorage(active)
            }
        } catch (_: RejectedExecutionException) {
            // The activity has already closed.
        }
    }

    // Invalidate on the control executor before main can launch an already prepared login.
    private fun invalidateLogin(id: String, clearVault: Boolean = false) {
        val token = Any()
        invalidating[id] = token
        val revision = bumpIntentRevision(id)
        // Clear persistent intent synchronously on control so onDestroy() cannot drop a confirmed disconnect.
        if (clearVault && intentRevisions[id]?.get() == revision) {
            clearReconnectStorage(listOf(id))
        }
        main.post {
            disconnect(id, forceEvent = true)
            invalidating.remove(id, token)
        }
    }

    private val mayRetry get() = appForeground || background.canReconnect

    private fun cancelPending(id: String): Login? {
        val request = pending.remove(id)
        request?.timer?.let(main::removeCallbacks)
        return request
    }

    private fun retryPhase(id: String, delay: Long = 0) {
        val reason = if (networkPolicy.hasNetwork) "connectingSsh" else "waitingForNetwork"
        val phase = json("type" to "phase", "reason" to reason, "auto" to true)
        if (delay > 0) phase.put("retryInMs", delay)
        deliver(hostEvent(id, phase))
    }

    private fun queueRetry(id: String, delay: Long = 0) {
        cancelPending(id)
        val request = Login(auto = true)
        pending[id] = request
        if (!networkPolicy.hasNetwork) {
            retryPhase(id)
        } else if (delay > 0) {
            retryPhase(id, delay)
            val timer = Runnable {
                if (pending[id] !== request) return@Runnable
                request.timer = null
                startPending(id)
            }
            request.timer = timer
            main.postDelayed(timer, delay)
        } else {
            if (!mayRetry || id in closing) retryPhase(id)
            startPending(id)
        }
    }

    private fun wakeRetries() {
        if (stopped || !mayRetry) return
        for ((id, request) in pending.toMap()) {
            if (!request.auto) continue
            request.timer?.let(main::removeCallbacks)
            request.timer = null
            startPending(id)
        }
    }

    private fun restoreStartupHosts(saved: Set<String>) {
        if (stopped || startupRestoreDone) return
        startupRestoreDone = true
        if (saved.isEmpty()) return
        val candidates = saved.filter {
            it !in touchedHosts && !sessions.containsKey(it) && it !in pending && !invalidating.containsKey(it)
        }
        val restored = reconnectPolicy.restoreDesired(candidates)
        for (id in restored) queueRetry(id)
        if (restored.isNotEmpty()) updateConnections()
    }

    private fun restoreExhaustedOnResume() {
        if (stopped || !mayRetry) return
        val busy = sessions.keys + pending.keys + invalidating.keys
        val targets = reconnectPolicy.prepareResumeRetry(busy)
        for (id in targets) queueRetry(id)
        if (targets.isNotEmpty()) updateConnections()
    }

    private fun connect(id: String) {
        if (stopped || sessions.containsKey(id) || pending[id]?.auto == false) return
        // A tap racing an expired timer joins the same attempt.
        if (pending[id]?.preparing == true) return
        val keepDesired = reconnectPolicy.isEligible(id)
        cancelPending(id)
        touchedHosts.add(id)
        if (keepDesired) {
            reconnectPolicy.clearTransientState(id)
        } else {
            reconnectPolicy.recordManualConnect(id)
            persistIntent(id, false)
        }
        pending[id] = Login(auto = false)
        startPending(id)
        updateConnections()
    }

    private fun startPending(id: String) {
        val request = pending[id] ?: return
        if (stopped || invalidating.containsKey(id) || id in closing || request.timer != null || request.preparing) return
        if (request.auto) {
            if (!mayRetry || stabilizing || !networkPolicy.hasNetwork || !reconnectPolicy.isEligible(id)) return
            retryPhase(id)
        }
        request.preparing = true
        onControl {
            val active = try {
                createConnection(id, request.auto)
            } catch (_: Exception) {
                null
            }
            main.post {
                if (stopped || invalidating.containsKey(id) || pending[id] !== request) {
                    active?.connection?.close()
                    return@post
                }
                request.preparing = false
                if (request.auto && (!mayRetry || stabilizing || !networkPolicy.hasNetwork)) {
                    active?.connection?.close()
                    return@post
                }
                pending.remove(id)
                if (active == null) {
                    touchedHosts.add(id)
                    reconnectPolicy.recordManualDisconnect(id)
                    persistIntent(id, false)
                    val failed = json("type" to "disconnected", "reason" to "loginSettingsUnavailable",
                        "willReconnect" to false)
                    if (request.auto) failed.put("auto", true)
                    deliver(hostEvent(id, failed))
                    updateConnections()
                    return@post
                }
                sessions[id] = active
                val start = {
                    if (!stopped && sessions[id] === active) {
                        active.networkId = networkPolicy.snapshotNetworkId()
                        network.execute {
                            if (!stopped && !invalidating.containsKey(id) && sessions[id] === active) {
                                active.connection.run()
                            }
                        }
                    }
                }
                if (request.auto) start() else background.beforeLogin(start)
            }
        }
    }

    private fun createConnection(id: String, auto: Boolean): Active {
        val owner = UUID.randomUUID().toString()
        val host = vault.host(id)
        if (auto && host.mode != "key") throw UserError("selectKey")
        val interaction = object : SshAuth.Interaction {
            override fun request(challenge: Challenge): Array<String>? {
                if (!auto && challenge.kind != Challenge.Kind.HOST_KEY && sessions[id]?.owner == owner) {
                    // Revoke prior auto-reconnect eligibility as soon as a real interactive prompt is requested.
                    persistClearBatch(listOf(id))
                    main.post {
                        if (sessions[id]?.owner == owner) {
                            touchedHosts.add(id)
                            reconnectPolicy.recordInteractiveOrAuthStop(id)
                        }
                    }
                }
                val answer = dialogs.ask(owner, host, challenge) { sessions[id]?.owner == owner }
                if (answer != null) {
                    fromHost(id, owner, json("type" to "phase", "reason" to "waitingForServer"))
                }
                return answer
            }

            override fun notice(message: String) {
                fromHost(id, owner, json("type" to "notice", "message" to message.take(4096)))
            }
        }
        val connection = Connection(host, vault, interaction, autoAttempt = auto, emit = { fromHost(id, owner, it) }) { tab, bytes ->
            fromTerminal(id, owner, tab, bytes)
        }
        return Active(owner, connection, auto)
    }

    private fun disconnect(id: String, update: Boolean = true, forceEvent: Boolean = false, persist: Boolean = true) {
        if (stopped) return
        touchedHosts.add(id)
        val wasEligible = reconnectPolicy.isEligible(id)
        reconnectPolicy.recordManualDisconnect(id)
        if (persist) persistIntent(id, false)
        val request = cancelPending(id)
        val old = sessions.remove(id)
        if (old == null && request == null && !wasEligible && !forceEvent) return
        if (old != null) closeWithBarrier(id, old)
        deliver(hostEvent(id, json("type" to "disconnected", "reason" to "", "willReconnect" to false)))
        if (update) updateConnections()
    }

    private fun saveKey(label: String, data: ByteArray) {
        snapshot("keyAdded", vault.addKey(label, data))
    }

    private fun chooseKey(label: String) {
        fileLabel = label
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
        try {
            startActivityForResult(intent, OPEN_KEY)
        } catch (_: ActivityNotFoundException) {
            fileLabel = null
            problem("filePickerUnavailable")
        }
    }

    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request, result, data)
        if (request != OPEN_KEY) return
        val label = fileLabel
        fileLabel = null
        val uri = data?.data
        if (result != RESULT_OK || uri == null || label == null) {
            send(json("type" to "keyCancelled"))
            return
        }
        if (uri.scheme != "content") {
            problem("chooseLocalKey")
            return
        }
        onControl {
            val bytes = ByteArray(Identities.LIMIT + 1)
            try {
                var total = 0
                val stream = try {
                    contentResolver.openInputStream(uri) ?: throw UserError("keyFileUnreadable")
                } catch (e: IOException) {
                    throw UserError("keyFileUnreadable", e)
                } catch (e: SecurityException) {
                    throw UserError("keyFileUnreadable", e)
                }
                stream.use {
                    while (total < bytes.size) {
                        val count = it.read(bytes, total, bytes.size - total)
                        if (count <= 0) break
                        total += count
                    }
                }
                validate(total <= Identities.LIMIT, "invalidKeySize")
                saveKey(label, bytes.copyOf(total))
            } finally {
                bytes.fill(0)
            }
        }
    }

    private fun pasteKey(label: String) {
        val strings = language.current
        val input = EditText(this).apply {
            hint = strings["pasteKeyHint"]
            setSingleLine(false)
            minLines = 3
            maxLines = 5
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        }
        val margin = (resources.displayMetrics.density * 22).toInt()
        val container = FrameLayout(this).apply {
            setPadding(margin, margin, margin, 0)
            addView(input, FrameLayout.LayoutParams(-1, -2))
        }
        var submitted = false
        val dialog = AlertDialog.Builder(this).setTitle(strings["importKey"])
            .setView(container)
            .setNegativeButton(strings["cancel"], null)
            .setPositiveButton(strings["importAction"]) { _, _ ->
                submitted = true
                val key = (input.text.toString().trim() + "\n").toByteArray()
                onControl { saveKey(label, key) }
            }.create()
        pasteDialog = dialog
        dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        dialog.setOnDismissListener {
            input.text.clear()
            pasteDialog = null
            if (!submitted) send(json("type" to "keyCancelled"))
        }
        dialog.show()
    }

    private companion object {
        const val ORIGIN = "https://appassets.androidplatform.net/"
        const val OPEN_KEY = 1
    }
}
