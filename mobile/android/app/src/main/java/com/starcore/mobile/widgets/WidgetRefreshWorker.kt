package com.starcore.mobile.widgets

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Refreshes every home screen widget: one read of the server (the home screen widgets' endpoint,
 * then the own source of each placed widget that has one), then a redraw. Every 15 minutes at most - Android's floor for periodic
 * work - and once at once when a widget is placed or the app hands over a server.
 */
class WidgetRefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val store = WidgetStore(applicationContext)
        val server = store.server()
        if (server != null) {
            val placed = StarCoreWidgetProvider.ids(applicationContext).toList()
                .mapNotNull { store.instance(it) }
                .map { WidgetRules.sourceKey(it.satellite, it.widgetId) }
                .toSet()
            val (fetch, snapshot) = WidgetClient(server.origin, server.token).fetch(store.snapshot(), placed)
            store.saveResult(fetch, snapshot)
        }
        StarCoreWidgetProvider.drawAll(applicationContext)
        return Result.success()
    }

    companion object {
        private const val PERIODIC = "starcore.widgets.refresh"
        private const val NOW = "starcore.widgets.refresh.now"

        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<WidgetRefreshWorker>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
        }

        fun runNow(context: Context) {
            WorkManager.getInstance(context)
                .enqueueUniqueWork(NOW, ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<WidgetRefreshWorker>().build())
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).apply {
                cancelUniqueWork(PERIODIC)
                cancelUniqueWork(NOW)
            }
        }
    }
}
