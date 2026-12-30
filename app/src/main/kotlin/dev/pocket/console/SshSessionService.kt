package dev.pocket.console

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.ResultReceiver

/** A foreground lifetime for existing connections. Only PocketActivity owns the SSH sessions. */
class SshSessionService : Service() {
    private var client: ResultReceiver? = null
    private val blocked = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (!notificationsAvailable(context)) finish(BLOCKED)
        }
    }

    override fun onCreate() {
        super.onCreate()
        val filter = IntentFilter().apply {
            addAction(NotificationManager.ACTION_APP_BLOCK_STATE_CHANGED)
            addAction(NotificationManager.ACTION_NOTIFICATION_CHANNEL_BLOCK_STATE_CHANGED)
        }
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(blocked, filter, RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(blocked, filter)
        }
    }

    override fun onBind(intent: Intent) = null

    @Suppress("DEPRECATION")
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            DISCONNECT -> finish(DISCONNECT_ALL)
            DISMISS -> finish(DISMISSED)
            START -> {
                client = intent.getParcelableExtra<ResultReceiver>(CLIENT)
                val notice = intent.getParcelableExtra<Notification>(NOTICE)
                if (notice == null || client == null) {
                    finish(FAILED)
                    return START_NOT_STICKY
                }
                try {
                    if (Build.VERSION.SDK_INT >= 34) {
                        startForeground(ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
                    } else {
                        startForeground(ID, notice)
                    }
                    if (notificationsAvailable(this)) client?.send(STARTED, null) else finish(BLOCKED)
                } catch (_: RuntimeException) {
                    finish(FAILED)
                }
            }
            else -> stopSelfResult(startId)
        }
        return START_NOT_STICKY
    }

    private fun finish(result: Int) {
        client?.send(result, null)
        client = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        unregisterReceiver(blocked)
        client?.send(FAILED, null)
        client = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    internal companion object {
        const val ID = 1
        const val CHANNEL = "ssh_connections"
        const val STARTED = 1
        const val DISCONNECT_ALL = 2
        const val BLOCKED = 3
        const val DISMISSED = 4
        const val FAILED = 5
        private const val START = "start"
        private const val DISCONNECT = "disconnect"
        private const val DISMISS = "dismiss"
        private const val CLIENT = "client"
        private const val NOTICE = "notification"

        fun notificationsAvailable(context: Context): Boolean {
            val manager = context.getSystemService(NotificationManager::class.java)
            return manager.areNotificationsEnabled() &&
                manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
        }

        fun start(context: Context, notice: Notification, client: ResultReceiver) {
            val intent = Intent(context, SshSessionService::class.java).setAction(START)
                .putExtra(CLIENT, client).putExtra(NOTICE, notice)
            checkNotNull(context.startForegroundService(intent))
        }

        fun notification(context: Context, count: Int, strings: AppLanguage.Catalog): Notification {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(
                CHANNEL, strings["notificationChannel"], NotificationManager.IMPORTANCE_LOW
            ))
            val launch = Intent(context, PocketActivity::class.java)
                .setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            val open = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
            fun command(action: String) = PendingIntent.getService(
                context, 0, Intent(context, SshSessionService::class.java).setAction(action),
                PendingIntent.FLAG_IMMUTABLE
            )
            val title = if (count == 0) strings["connectingSsh"]
                else if (count == 1) strings["activeConnection"]
                else strings["activeConnections"].replace("{count}", count.toString())
            val builder = Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_mark_monochrome)
                .setContentTitle(title)
                .setContentIntent(open)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setOngoing(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setDeleteIntent(command(DISMISS))
                .addAction(Notification.Action.Builder(null, strings["returnToApp"], open).build())
                .addAction(Notification.Action.Builder(null, strings["disconnectAll"], command(DISCONNECT)).build())
            if (Build.VERSION.SDK_INT >= 31) {
                builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            }
            return builder.build()
        }
    }
}
