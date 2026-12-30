package dev.pocket.console

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ResultReceiver
import android.provider.Settings
import org.json.JSONObject

/** Main-thread lifecycle for the user-visible SSH notification, including login challenges. */
internal class BackgroundSsh(
    private val activity: Activity,
    private val language: AppLanguage,
    private val publish: (JSONObject) -> Unit,
    private val serviceReady: () -> Unit,
    private val disconnectAll: () -> Unit
) {
    private val preferences = activity.getSharedPreferences("display", Context.MODE_PRIVATE)
    private val manager = activity.getSystemService(NotificationManager::class.java)
    private var enabled = preferences.getBoolean("backgroundSsh", true)
    val canReconnect get() = enabled && service?.started == true
    private var recovering = false
    private var issue = if (preferences.getBoolean("backgroundBlocked", false)) "backgroundBlocked" else ""
    private var visible = false
    private var closed = false
    private var requesting = false
    private val pending = mutableListOf<() -> Unit>()
    private var online = 0
    private var service: Client? = null

    fun resume() {
        visible = true
        refresh()
        startPending()
    }

    fun pause() {
        visible = false
    }

    fun close() {
        visible = false
        closed = true
        pending.clear()
        stop()
    }

    private fun needsPermission() = Build.VERSION.SDK_INT >= 33 &&
        activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED

    // Wait for the system permission prompt to finish before showing an SSH challenge.
    fun beforeLogin(start: () -> Unit) {
        if (closed) return
        pending.add(start)
        startPending()
    }

    private fun startPending() {
        if (!visible || requesting || pending.isEmpty()) return
        if (enabled && needsPermission()) {
            select(true)
            return
        }
        val jobs = pending.toList()
        pending.clear()
        jobs.forEach { it() }
    }

    fun connections(count: Int, recovering: Boolean) {
        this.recovering = recovering
        online = count
        refresh()
    }

    fun select(value: Boolean) {
        if (closed || !visible || requesting) return
        if (value && needsPermission()) {
            requesting = true
            try {
                activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), PERMISSION)
            } catch (_: RuntimeException) {
                permissionResult(false)
            }
            return
        }
        save(value)
        refresh()
    }

    fun permissionResult(granted: Boolean) {
        if (!requesting || closed) return
        requesting = false
        save(granted, if (granted) "" else "backgroundBlocked")
        refresh()
        startPending()
    }

    private fun save(value: Boolean, reason: String = "") {
        enabled = value
        issue = reason
        preferences.edit().putBoolean("backgroundSsh", value)
            .putBoolean("backgroundBlocked", reason == "backgroundBlocked").apply()
    }

    fun notificationSettings() {
        if (!visible || closed) return
        try {
            val channelDisabled = manager.areNotificationsEnabled() &&
                manager.getNotificationChannel(SshSessionService.CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE
            val action = if (channelDisabled) Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS
                else Settings.ACTION_APP_NOTIFICATION_SETTINGS
            val intent = Intent(action).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
            if (channelDisabled) intent.putExtra(Settings.EXTRA_CHANNEL_ID, SshSessionService.CHANNEL)
            activity.startActivity(intent)
        } catch (_: RuntimeException) {
            publish(json("type" to "error", "reason" to "backgroundBlocked"))
        }
    }

    fun refresh() {
        if (closed) return
        try {
            val firstRequest = enabled && !preferences.contains("backgroundSsh") && needsPermission()
            if (!firstRequest && (enabled || issue == "backgroundBlocked" || issue == "backgroundReady")) {
                val available = SshSessionService.notificationsAvailable(activity)
                if (!available && issue != "backgroundBlocked") save(false, "backgroundBlocked")
                if (available && issue == "backgroundBlocked") save(false, "backgroundReady")
            }
            val current = service
            when {
                !enabled || firstRequest || (online == 0 && (!recovering || current == null)) -> stop()
                current == null && visible -> {
                    val client = Client(online, language.current)
                    val notice = SshSessionService.notification(activity, online, client.strings)
                    SshSessionService.start(activity, notice, client)
                    service = client
                }
                current != null && current.started &&
                    (current.count != online || current.strings !== language.current) -> {
                    val notice = SshSessionService.notification(activity, online, language.current)
                    manager.notify(SshSessionService.ID, notice)
                    current.count = online
                    current.strings = language.current
                }
            }
        } catch (_: RuntimeException) {
            save(false, "backgroundFailed")
            stop()
        }
        publish(json("type" to "background", "enabled" to enabled, "issue" to issue))
    }

    private fun stop() {
        // Android requires a requested service to promote itself even if the last host
        // disconnected during launch. The STARTED callback finishes that pending stop.
        if (service?.started != true) return
        service = null
        val intent = Intent(activity, SshSessionService::class.java)
        activity.stopService(intent)
    }

    private inner class Client(var count: Int, var strings: AppLanguage.Catalog) :
        ResultReceiver(Handler(Looper.getMainLooper())) {
        var started = false

        override fun onReceiveResult(resultCode: Int, data: Bundle?) {
            if (service !== this) return
            if (resultCode == SshSessionService.STARTED) {
                started = true
                if (closed) stop() else {
                    refresh()
                    if (canReconnect) serviceReady()
                }
                return
            }
            service = null
            if (closed) return
            when (resultCode) {
                SshSessionService.DISCONNECT_ALL -> {
                    online = 0
                    disconnectAll()
                }
                SshSessionService.BLOCKED -> save(false, "backgroundBlocked")
                SshSessionService.DISMISSED -> save(false)
                else -> save(false, "backgroundFailed")
            }
            refresh()
        }
    }

    companion object {
        const val PERMISSION = 12
    }
}
