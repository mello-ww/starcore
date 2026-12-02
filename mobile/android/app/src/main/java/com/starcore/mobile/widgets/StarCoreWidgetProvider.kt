package com.starcore.mobile.widgets

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.os.Bundle

/**
 * The one home screen widget the app ships. It shows whichever widget a Satellite declares in
 * its ui.json (UI contract 1.1), chosen when it is placed (WidgetConfigActivity): the app knows
 * the contract, never a Satellite.
 */
class StarCoreWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
        appWidgetIds.forEach { draw(context, manager, it) }
        WidgetRefreshWorker.schedule(context)
        WidgetRefreshWorker.runNow(context)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, appWidgetId: Int, options: Bundle) {
        draw(context, manager, appWidgetId)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val store = WidgetStore(context)
        appWidgetIds.forEach { store.removeInstance(it) }
    }

    override fun onDisabled(context: Context) {
        WidgetRefreshWorker.cancel(context)
    }

    companion object {
        private const val DEFAULT_HEIGHT_DP = 110

        fun ids(context: Context): IntArray =
            AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, StarCoreWidgetProvider::class.java))

        fun drawAll(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            ids(context).forEach { draw(context, manager, it) }
        }

        fun draw(context: Context, manager: AppWidgetManager, appWidgetId: Int) {
            val options = manager.getAppWidgetOptions(appWidgetId)
            val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, DEFAULT_HEIGHT_DP)
                .takeIf { it > 0 } ?: DEFAULT_HEIGHT_DP
            // the width in portrait, which the text is fitted into (0 when the launcher gives none)
            val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
            manager.updateAppWidget(appWidgetId, WidgetRenderer.render(context, appWidgetId, WidgetStore(context), height, width))
        }
    }
}
