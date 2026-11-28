package com.starcore.mobile.files

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The system notification of the transfers the files module follows (client capability
 * device.transfers, the app's transfers screen): while one runs, TransferService holds it in the
 * foreground with a progress bar kept up to date, so the transfer goes on with the app in the
 * background. The next one in the queue takes the same notification over; once the last has
 * ended it becomes what happened - done, or what failed - or goes when every one was cancelled.
 * Everything here runs on the main thread.
 */
object TransferNotices {
    private const val CHANNEL = "transfers"
    const val NOTICE_ID = 4720
    // what happened has its own id: a notification the service detached is posted again by the
    // system, later, as it was, which would cover a result given the same id
    const val RESULT_ID = 4721
    // how long the notification waits after a transfer for the next one before it settles
    private const val LINGER_MS = 1_500L
    private const val UPDATE_MS = 500L

    private class Running(val key: String, val name: String, val upload: Boolean) {
        var received = 0L
        var total = 0L
    }

    private val main = Handler(Looper.getMainLooper())
    private var context: Context? = null
    private var current: Running? = null
    // what the notification shows while it lingers: the last one that ran
    private var shown: Running? = null
    private val finished = mutableListOf<TransferText.Finished>()
    private var service: TransferService? = null
    private var starting = false
    private var stopWhenStarted = false
    private var lastUpdate = 0L
    private val settle = Runnable { stopNow() }

    fun begin(context: Context, key: String, name: String, upload: Boolean) {
        main.post {
            this.context = context.applicationContext
            // the last result gives way to what runs now
            NotificationManagerCompat.from(context.applicationContext).cancel(RESULT_ID)
            main.removeCallbacks(settle)
            stopWhenStarted = false
            val running = Running(key, name, upload)
            current = running
            shown = running
            lastUpdate = 0L
            if (service != null || starting) {
                show()
                return@post
            }
            starting = true
            try {
                ContextCompat.startForegroundService(this.context!!, Intent(this.context, TransferService::class.java))
            } catch (error: Exception) {
                // a foreground service isn't allowed now: the notification alone, without one
                starting = false
                show()
            }
        }
    }

    fun progress(key: String, received: Long, total: Long) {
        main.post {
            val running = current?.takeIf { it.key == key } ?: return@post
            running.received = received
            running.total = total
            if (TransferText.due(lastUpdate, SystemClock.elapsedRealtime(), UPDATE_MS)) show()
        }
    }

    /** `error` is null when it was done; a cancelled one leaves nothing in the result. */
    fun end(key: String, error: String?, cancelled: Boolean) {
        main.post {
            val running = current?.takeIf { it.key == key } ?: return@post
            current = null
            if (!cancelled) finished.add(TransferText.Finished(running.name, running.upload, error))
            main.removeCallbacks(settle)
            main.postDelayed(settle, LINGER_MS)
        }
    }

    /** Takes everything down at once: the app's JavaScript is going away. */
    fun stopAll() {
        main.post {
            main.removeCallbacks(settle)
            current = null
            finished.clear()
            val running = service
            if (running != null) {
                running.stopForeground(Service.STOP_FOREGROUND_REMOVE)
                running.stopSelf()
                service = null
            } else if (starting) {
                stopWhenStarted = true
            } else {
                context?.let { NotificationManagerCompat.from(it).cancel(NOTICE_ID) }
            }
            shown = null
        }
    }

    /** The service has started: it takes the notification into the foreground at once, as it
     * must, even when what it was started for has already ended. */
    internal fun started(started: TransferService) {
        starting = false
        service = started
        context = context ?: started.applicationContext
        val notice = ongoing(started)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                started.startForeground(NOTICE_ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                started.startForeground(NOTICE_ID, notice)
            }
        } catch (error: RuntimeException) {
            // the system refused the foreground now: the notification alone, without the service
            started.stopSelf()
            service = null
            stopWhenStarted = false
            if (current == null) stopNow() else show()
            return
        }
        if (stopWhenStarted) {
            stopWhenStarted = false
            if (current == null && finished.isEmpty()) {
                started.stopForeground(Service.STOP_FOREGROUND_REMOVE)
                started.stopSelf()
                service = null
                shown = null
            } else {
                stopNow()
            }
        }
    }

    internal fun destroyed(gone: TransferService) {
        if (service === gone) service = null
    }

    /** Once nothing has run for a while: the result in place of the progress, or nothing. */
    private fun stopNow() {
        if (current != null) return
        val running = service
        if (running == null && starting) {
            stopWhenStarted = true
            return
        }
        val target = context ?: return
        val result = TransferText.result(finished)
        val manager = NotificationManagerCompat.from(target)
        if (running != null) {
            running.stopForeground(Service.STOP_FOREGROUND_REMOVE)
            running.stopSelf()
            service = null
        }
        manager.cancel(NOTICE_ID)
        if (result != null) notify(manager, RESULT_ID, resultNotice(target, result))
        finished.clear()
        shown = null
    }

    private fun show() {
        val target = context ?: return
        lastUpdate = SystemClock.elapsedRealtime()
        notify(NotificationManagerCompat.from(target), NOTICE_ID, ongoing(target))
    }

    private fun notify(manager: NotificationManagerCompat, id: Int, notice: Notification) {
        // without the notification permission (Android 13 and later) nothing shows: the
        // transfers screen still does
        try {
            manager.notify(id, notice)
        } catch (error: SecurityException) {
        }
    }

    private fun ensureChannel(target: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = target.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL) != null) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Transfers", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Downloads and uploads in progress"
                setShowBadge(false)
            },
        )
    }

    private fun opensApp(target: Context): PendingIntent? {
        val launch = target.packageManager.getLaunchIntentForPackage(target.packageName) ?: return null
        return PendingIntent.getActivity(target, NOTICE_ID, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun ongoing(target: Context): Notification {
        ensureChannel(target)
        val running = current ?: shown
        val upload = running?.upload == true
        val builder = NotificationCompat.Builder(target, CHANNEL)
            .setSmallIcon(if (upload) android.R.drawable.stat_sys_upload else android.R.drawable.stat_sys_download)
            .setContentTitle(TransferText.ongoingTitle(running?.name ?: "", upload))
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(opensApp(target))
        if (running != null) {
            val text = TransferText.progressText(running.received, running.total)
            if (text.isNotEmpty()) builder.setContentText(text)
            if (current == null) {
                builder.setProgress(100, 100, false)
            } else if (running.total > 0) {
                builder.setProgress(100, TransferText.percent(running.received, running.total), false)
            } else {
                builder.setProgress(0, 0, true)
            }
        }
        return builder.build()
    }

    private fun resultNotice(target: Context, result: TransferText.Result): Notification {
        ensureChannel(target)
        val icon = when {
            result.failed -> android.R.drawable.stat_notify_error
            result.upload -> android.R.drawable.stat_sys_upload_done
            else -> android.R.drawable.stat_sys_download_done
        }
        val builder = NotificationCompat.Builder(target, CHANNEL)
            .setSmallIcon(icon)
            .setContentTitle(result.title)
            .setCategory(if (result.failed) NotificationCompat.CATEGORY_ERROR else NotificationCompat.CATEGORY_STATUS)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setAutoCancel(true)
            .setContentIntent(opensApp(target))
        result.text?.let { builder.setContentText(it).setStyle(NotificationCompat.BigTextStyle().bigText(it)) }
        return builder.build()
    }
}
