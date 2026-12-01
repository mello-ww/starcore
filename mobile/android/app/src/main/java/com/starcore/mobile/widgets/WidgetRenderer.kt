package com.starcore.mobile.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import android.widget.RemoteViews
import com.starcore.mobile.MainActivity
import com.starcore.mobile.R

/** Draws one home screen widget from what WidgetRules decides it shows. */
object WidgetRenderer {
    fun render(context: Context, appWidgetId: Int, store: WidgetStore, heightDp: Int): RemoteViews {
        val config = store.instance(appWidgetId)
        val last = if (store.hasServer()) store.lastFetch() else Fetch.SIGNED_OUT
        val view = WidgetRules.view(config, store.snapshot(), last)
        val mono = config?.mono ?: false
        val views = RemoteViews(context.packageName, R.layout.starcore_widget)

        views.setInt(R.id.widget_accent, "setColorFilter", WidgetLayout.accentColor(store.accent(), mono))
        views.setTextViewText(R.id.widget_title, (view as? ViewState.Ready)?.model?.title ?: context.getString(R.string.widget_label))
        views.removeAllViews(R.id.widget_rows)

        val message = WidgetLayout.message(view)
        views.setViewVisibility(R.id.widget_message, if (message != null) View.VISIBLE else View.GONE)
        views.setViewVisibility(R.id.widget_rows, if (message != null) View.GONE else View.VISIBLE)
        views.setTextViewText(R.id.widget_message, message ?: "")

        val stale = (view as? ViewState.Ready)?.let { WidgetLayout.staleLabel(it) }
        views.setViewVisibility(R.id.widget_stale, if (stale != null) View.VISIBLE else View.GONE)
        views.setTextViewText(R.id.widget_stale, stale ?: "")

        if (view is ViewState.Ready) {
            for (row in WidgetLayout.fit(view.model.rows, heightDp)) views.addView(R.id.widget_rows, row(context, row, mono))
        }
        views.setOnClickPendingIntent(R.id.widget_root, tap(context, appWidgetId, view))
        return views
    }

    private fun row(context: Context, row: Row, mono: Boolean): RemoteViews = when (row) {
        is Row.Status -> RemoteViews(context.packageName, R.layout.starcore_widget_row_status).apply {
            setInt(R.id.row_dot, "setColorFilter", WidgetLayout.dotColor(row.tone, mono))
            setTextViewText(R.id.row_label, row.label)
            setTextViewText(R.id.row_detail, row.detail ?: "")
        }
        is Row.Metric -> RemoteViews(context.packageName, R.layout.starcore_widget_row_metric).apply {
            setTextViewText(R.id.row_label, row.label)
            setTextViewText(R.id.row_value, row.text)
            if (row.fraction != null) {
                setImageViewBitmap(R.id.row_bar, bar(WidgetLayout.segments(row.fraction), WidgetLayout.barColor(row.tone)))
            } else {
                setViewVisibility(R.id.row_bar, View.GONE)
            }
        }
        is Row.Field -> RemoteViews(context.packageName, R.layout.starcore_widget_row_field).apply {
            setTextViewText(R.id.row_label, row.label)
            setTextViewText(R.id.row_value, row.text)
        }
        is Row.Text -> RemoteViews(context.packageName, R.layout.starcore_widget_row_text).apply {
            setTextViewText(R.id.row_label, row.text)
        }
        is Row.Item -> RemoteViews(context.packageName, R.layout.starcore_widget_row_item).apply {
            setInt(R.id.row_dot, "setColorFilter", WidgetLayout.dotColor(row.tone, mono))
            setTextViewText(R.id.row_label, row.title)
        }
    }

    /** A segmented bar, as in the mockups: `lit` of 12 rounded segments in `color`. */
    private fun bar(lit: Int, color: Int): Bitmap {
        val width = 480
        val height = 16
        val gap = 8f
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val segment = (width - gap * (WidgetLayout.SEGMENTS - 1)) / WidgetLayout.SEGMENTS
        for (index in 0 until WidgetLayout.SEGMENTS) {
            paint.color = if (index < lit) color else WidgetLayout.UNLIT
            val left = index * (segment + gap)
            canvas.drawRoundRect(RectF(left, 0f, left + segment, height.toFloat()), height / 2f, height / 2f, paint)
        }
        return bitmap
    }

    /** A tap opens the app; on a widget with nothing to show any more, it opens the choice again. */
    private fun tap(context: Context, appWidgetId: Int, view: ViewState): PendingIntent {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return if (view == ViewState.Unavailable) {
            val intent = Intent(context, WidgetConfigActivity::class.java)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                .setData(android.net.Uri.parse("starcore-widget://configure/$appWidgetId"))
            PendingIntent.getActivity(context, appWidgetId, intent, flags)
        } else {
            val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            PendingIntent.getActivity(context, 0, intent, flags)
        }
    }
}
