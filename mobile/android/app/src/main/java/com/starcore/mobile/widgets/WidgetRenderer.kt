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

/**
 * Draws one home screen widget from what WidgetRules decides it shows. Its text is drawn into
 * images by TextPainter, fitted into the width the launcher gives the widget.
 */
object WidgetRenderer {
    private const val GAP_DP = 8
    private const val DOT_DP = 16 // a header or status dot and its margin
    private const val ITEM_DOT_DP = 14

    fun render(context: Context, appWidgetId: Int, store: WidgetStore, heightDp: Int, widthDp: Int): RemoteViews {
        val config = store.instance(appWidgetId)
        val last = if (store.hasServer()) store.lastFetch() else Fetch.SIGNED_OUT
        val view = WidgetRules.view(config, store.snapshot(), last)
        val mono = config?.mono ?: false
        val views = RemoteViews(context.packageName, R.layout.starcore_widget)
        val text = Text(context, WidgetText.contentWidthDp(widthDp))

        views.setInt(R.id.widget_accent, "setColorFilter", WidgetLayout.accentColor(store.accent(), mono))
        views.removeAllViews(R.id.widget_rows)

        val stale = (view as? ViewState.Ready)?.let { WidgetLayout.staleLabel(it) }
        val staleWidth = text.set(views, R.id.widget_stale, stale, WidgetText.STALE, text.content / 2)
        val title = (view as? ViewState.Ready)?.model?.title ?: context.getString(R.string.widget_label)
        text.set(views, R.id.widget_title, title, WidgetText.TITLE, text.content - text.px(DOT_DP) - staleWidth - text.px(GAP_DP))

        val message = WidgetLayout.message(view)
        views.setViewVisibility(R.id.widget_message, if (message != null) View.VISIBLE else View.GONE)
        views.setViewVisibility(R.id.widget_rows, if (message != null) View.GONE else View.VISIBLE)
        text.set(views, R.id.widget_message_text, message, WidgetText.MESSAGE, text.content)

        if (view is ViewState.Ready) {
            val textScale = context.resources.configuration.fontScale
            for (row in WidgetLayout.fit(view.model.rows, heightDp, textScale)) views.addView(R.id.widget_rows, row(context, text, row, mono))
        }
        views.setOnClickPendingIntent(R.id.widget_root, tap(context, appWidgetId, view))
        return views
    }

    private fun row(context: Context, text: Text, row: Row, mono: Boolean): RemoteViews = when (row) {
        is Row.Status -> RemoteViews(context.packageName, R.layout.starcore_widget_row_status).apply {
            setInt(R.id.row_dot, "setColorFilter", WidgetLayout.dotColor(row.tone, mono))
            val detail = text.set(this, R.id.row_detail, row.detail, WidgetText.STATUS_DETAIL, text.content / 2)
            text.set(this, R.id.row_label, row.label, WidgetText.STATUS_LABEL, text.content - text.px(DOT_DP) - detail - text.px(GAP_DP))
        }
        is Row.Metric -> RemoteViews(context.packageName, R.layout.starcore_widget_row_metric).apply {
            labelAndValue(this, text, row.label, row.text, WidgetText.METRIC_VALUE)
            if (row.fraction != null) {
                setImageViewBitmap(R.id.row_bar, bar(WidgetLayout.segments(row.fraction), WidgetLayout.barColor(row.tone)))
            } else {
                setViewVisibility(R.id.row_bar, View.GONE)
            }
        }
        is Row.Field -> RemoteViews(context.packageName, R.layout.starcore_widget_row_field).apply {
            labelAndValue(this, text, row.label, row.text, WidgetText.FIELD_VALUE)
        }
        is Row.Text -> RemoteViews(context.packageName, R.layout.starcore_widget_row_text).apply {
            text.set(this, R.id.row_label, row.text, WidgetText.TEXT, text.content)
        }
        is Row.Dots -> RemoteViews(context.packageName, R.layout.starcore_widget_row_text)
        is Row.Item -> RemoteViews(context.packageName, R.layout.starcore_widget_row_item).apply {
            setInt(R.id.row_dot, "setColorFilter", WidgetLayout.dotColor(row.tone, mono))
            text.set(this, R.id.row_label, row.title, WidgetText.ITEM, text.content - text.px(ITEM_DOT_DP))
        }
    }

    /** A label on the left and its value on the right: the value first, the label in what is left. */
    private fun labelAndValue(views: RemoteViews, text: Text, label: String, value: String, valueStyle: TextStyle) {
        val valueWidth = text.set(views, R.id.row_value, value, valueStyle, text.content / 2)
        val labelWidth = WidgetText.labelWidth(text.content, valueWidth, text.px(GAP_DP))
        text.set(views, R.id.row_label, label, WidgetText.LABEL, labelWidth)
    }

    /** Puts a text's image into an ImageView, in its colour, read aloud as the text itself. */
    private class Text(context: Context, contentDp: Int) {
        private val painter = TextPainter(context)
        private val density = context.resources.displayMetrics.density
        val content = px(contentDp)

        fun px(dp: Int): Int = (dp * density).toInt()

        /** The width drawn, in px: 0 when the text is empty and its view hidden. */
        fun set(views: RemoteViews, id: Int, value: String?, style: TextStyle, maxWidthPx: Int): Int {
            val bitmap = value?.let { painter.draw(it, style, maxWidthPx) }
            if (bitmap == null) {
                views.setViewVisibility(id, View.GONE)
                return 0
            }
            views.setViewVisibility(id, View.VISIBLE)
            views.setImageViewBitmap(id, bitmap)
            views.setInt(id, "setColorFilter", style.color)
            views.setContentDescription(id, value)
            return bitmap.width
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
