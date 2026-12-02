package com.starcore.mobile.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.view.View
import android.widget.RemoteViews
import com.starcore.mobile.MainActivity
import com.starcore.mobile.R
import kotlin.math.min

/**
 * Draws one home screen widget from what WidgetRules decides it shows, in the form WidgetForm
 * plans: a card, a round widget or a pill. Text and shapes are drawn into images (TextPainter,
 * ShapePainter) at the size the launcher gives the widget.
 */
object WidgetRenderer {
    private const val GAP_DP = 8
    private const val DOT_DP = 16 // a header dot and its margin
    private const val COLUMN_GAP_DP = 14
    private const val ROUND_MARGIN_DP = 12

    fun render(context: Context, appWidgetId: Int, store: WidgetStore, heightDp: Int, widthDp: Int): RemoteViews {
        val config = store.instance(appWidgetId)
        val last = store.lastFetch().takeIf { store.hasServer() || it == Fetch.FULL } ?: Fetch.SIGNED_OUT
        val snapshot = store.snapshot()
        val view = WidgetRules.view(config, snapshot, last)
        val mono = config?.mono ?: false
        val draw = Drawing(context, widthDp, heightDp, WidgetLayout.accentColor(store.accent(), mono), mono)

        val views = if (view is ViewState.Ready) {
            val rows = if (view.layout == "card") {
                WidgetLayout.fit(view.model.rows, heightDp, context.resources.configuration.fontScale)
            } else {
                view.model.rows
            }
            val icon = snapshot?.let { WidgetRules.ownIcon(it.catalog, config?.satellite ?: "", view.model.icon) }
            when (val form = WidgetForm.plan(view.model.copy(rows = rows), view.layout, widthDp)) {
                is Form.Card -> draw.card(form, WidgetLayout.staleLabel(view))
                is Form.Round -> draw.round(form, icon)
                is Form.Pill -> draw.pill(form, icon)
            }
        } else {
            draw.message(WidgetLayout.message(view) ?: "")
        }
        views.setOnClickPendingIntent(R.id.widget_root, tap(context, appWidgetId, view))
        return views
    }

    /** What one redraw draws with: the widget's size, its colours and the painters. */
    private class Drawing(private val context: Context, widthDp: Int, heightDp: Int, private val accent: Int, private val mono: Boolean) {
        private val text = TextPainter(context)
        private val shapes = ShapePainter(context, text)
        private val density = context.resources.displayMetrics.density
        private val content = px(WidgetText.contentWidthDp(widthDp))
        private val widthPx = px(widthDp)
        private val heightPx = px(heightDp)

        fun px(dp: Int): Int = (dp * density).toInt()

        /** The glass's grain: shown only where the layout's clipToOutline keeps it inside the rounded corners (Android 12+). */
        private fun frost(views: RemoteViews, id: Int) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) views.setViewVisibility(id, View.VISIBLE)
        }

        fun message(message: String): RemoteViews = RemoteViews(context.packageName, R.layout.starcore_widget).apply {
            frost(this, R.id.widget_grain)
            setInt(R.id.widget_accent, "setColorFilter", accent)
            setText(this, R.id.widget_title, context.getString(R.string.widget_label), WidgetText.TITLE, content - px(DOT_DP))
            setViewVisibility(R.id.widget_rows, View.GONE)
            setViewVisibility(R.id.widget_message, View.VISIBLE)
            setText(this, R.id.widget_message_text, message, WidgetText.MESSAGE, content)
        }

        fun card(form: Form.Card, stale: String?): RemoteViews = RemoteViews(context.packageName, R.layout.starcore_widget).apply {
            frost(this, R.id.widget_grain)
            removeAllViews(R.id.widget_rows)
            setViewVisibility(R.id.widget_message, View.GONE)
            val header = form.header
            setInt(R.id.widget_accent, "setColorFilter", if (header.tone != null) toneColor(header.tone) else accent)
            val staleWidth = setText(this, R.id.widget_stale, stale, WidgetText.STALE, content / 2)
            val valueWidth = setText(this, R.id.widget_header_value, header.value, WidgetText.PILL_VALUE, content / 3)
            setText(this, R.id.widget_title, header.label, if (header.large) WidgetText.HEADER_LARGE else WidgetText.TITLE,
                content - px(DOT_DP) - staleWidth - valueWidth - 2 * px(GAP_DP))
            for (part in form.parts) addView(R.id.widget_rows, part(part))
        }

        private fun part(part: Part): RemoteViews = when (part) {
            is Part.Columns -> RemoteViews(context.packageName, R.layout.starcore_widget_part_columns).apply {
                val gap = px(COLUMN_GAP_DP)
                val column = (content - gap * (part.metrics.size - 1)) / part.metrics.size
                part.metrics.forEachIndexed { index, metric ->
                    addView(R.id.part_columns, column(metric, column, if (index < part.metrics.size - 1) gap else 0))
                }
            }
            is Part.MetricLine -> RemoteViews(context.packageName, R.layout.starcore_widget_part_line).apply {
                val metric = part.metric
                if (metric.fraction != null) {
                    setImageViewBitmap(R.id.line_bar, shapes.bar(content, px(8), WidgetLayout.segments(metric.fraction, LINE_SEGMENTS),
                        barColor(metric.tone), LINE_SEGMENTS))
                } else {
                    setViewVisibility(R.id.line_bar, View.GONE)
                }
                val right = part.detail ?: metric.text
                val rightStyle = if (part.detail != null) WidgetText.LABEL else WidgetText.METRIC_VALUE
                val rightWidth = setText(this, R.id.line_value, right, rightStyle, content / 2)
                setText(this, R.id.line_label, metric.label, WidgetText.LABEL, WidgetText.labelWidth(content, rightWidth, px(GAP_DP)))
            }
            is Part.Chips -> image(shapes.chips(part.items, content, mono), part.items.joinToString(", ") { it.title })
            is Part.Dots -> image(shapes.dots(part.levels, part.rows, content, accent), null)
            is Part.FieldLine -> RemoteViews(context.packageName, R.layout.starcore_widget_row_field).apply {
                val valueWidth = setText(this, R.id.row_value, part.field.text, WidgetText.FIELD_VALUE, content / 2)
                setText(this, R.id.row_label, part.field.label, WidgetText.LABEL, WidgetText.labelWidth(content, valueWidth, px(GAP_DP)))
            }
            is Part.TextLine -> RemoteViews(context.packageName, R.layout.starcore_widget_row_text).apply {
                setText(this, R.id.row_label, part.text, WidgetText.TEXT, content)
            }
        }

        private fun column(metric: Row.Metric, widthPx: Int, endMargin: Int): RemoteViews =
            RemoteViews(context.packageName, R.layout.starcore_widget_column).apply {
                val valueWidth = setText(this, R.id.column_value, metric.text, WidgetText.COLUMN_VALUE, widthPx)
                setText(this, R.id.column_label, metric.label, WidgetText.LABEL, WidgetText.labelWidth(widthPx, valueWidth, px(GAP_DP)))
                if (metric.fraction != null) {
                    setImageViewBitmap(R.id.column_bar, shapes.bar(widthPx, px(4), WidgetLayout.segments(metric.fraction), barColor(metric.tone)))
                } else {
                    setViewVisibility(R.id.column_bar, View.INVISIBLE)
                }
                // the gap after the column: its own end padding, as RemoteViews can't set margins
                setViewPadding(R.id.column_root, 0, 0, endMargin, 0)
            }

        private fun image(bitmap: Bitmap?, description: String?): RemoteViews =
            RemoteViews(context.packageName, R.layout.starcore_widget_part_image).apply {
                if (bitmap == null) {
                    setViewVisibility(R.id.part_image, View.GONE)
                } else {
                    setImageViewBitmap(R.id.part_image, bitmap)
                    if (description != null) setContentDescription(R.id.part_image, description)
                }
            }

        fun round(form: Form.Round, icon: OwnIcon?): RemoteViews = RemoteViews(context.packageName, R.layout.starcore_widget_round).apply {
            val size = (min(widthPx, heightPx) - 2 * px(ROUND_MARGIN_DP)).coerceAtLeast(px(48))
            val color = if (form.tone == "warn" || form.tone == "danger") toneColor(form.tone) else accent
            setImageViewBitmap(R.id.round_glass, shapes.round(size, form.fraction, color))
            val inner = (size * 0.7f).toInt()
            val glyph = if (form.fraction == null && icon != null) shapes.icon(icon, px(22), WidgetLayout.INK) else null
            if (glyph != null) {
                setViewVisibility(R.id.round_icon, View.VISIBLE)
                setImageViewBitmap(R.id.round_icon, glyph)
            }
            val valueStyle = if (form.fraction != null) WidgetText.ROUND_VALUE else WidgetText.DISC_VALUE
            setText(this, R.id.round_value, form.value, valueStyle, inner)
            // a ring's label sits above its value, a disc's under it (as the mockups)
            if (form.fraction != null) {
                setText(this, R.id.round_label, form.label, WidgetText.LABEL, inner)
                setText(this, R.id.round_under, form.under, WidgetText.SMALL_LABEL, inner)
            } else {
                setText(this, R.id.round_label, null, WidgetText.LABEL, inner)
                setText(this, R.id.round_under, form.label ?: form.under, WidgetText.LABEL, inner)
            }
        }

        fun pill(form: Form.Pill, icon: OwnIcon?): RemoteViews = RemoteViews(context.packageName, R.layout.starcore_widget_pill).apply {
            frost(this, R.id.pill_grain)
            val inner = widthPx - px(12) - px(36)
            val glyph = icon?.let { shapes.icon(it, px(16), accent) }
            when {
                glyph != null -> {
                    setViewVisibility(R.id.pill_dot, View.VISIBLE)
                    setImageViewBitmap(R.id.pill_dot, glyph)
                }
                form.dotTone != null -> {
                    setViewVisibility(R.id.pill_dot, View.VISIBLE)
                    setImageViewBitmap(R.id.pill_dot, shapes.dot(px(8), toneColor(form.dotTone)))
                }
            }
            val endWidth = setText(this, R.id.pill_end, form.end, WidgetText.SMALL_LABEL, inner / 3)
            val room = inner - endWidth - px(GAP_DP) - px(DOT_DP)
            setText(this, R.id.pill_label, form.label, WidgetText.SMALL_LABEL, room)
            setText(this, R.id.pill_value, form.value, WidgetText.PILL_VALUE, room)
            if (form.fraction != null) {
                setViewVisibility(R.id.pill_bar, View.VISIBLE)
                setImageViewBitmap(R.id.pill_bar, shapes.bar(room, px(4), WidgetLayout.segments(form.fraction), barColor(form.tone)))
            }
        }

        /** A metric's bar carries severity: neutral until `warn` or `danger`. */
        private fun barColor(tone: String): Int = WidgetLayout.barColor(tone)

        private fun toneColor(tone: String): Int = when (tone) {
            "ok" -> accent
            else -> WidgetLayout.dotColor(tone, mono)
        }

        /** Puts a text's image into an ImageView, in its colour, read aloud as the text itself; its width in px (0 when hidden). */
        fun setText(views: RemoteViews, id: Int, value: String?, style: TextStyle, maxWidthPx: Int): Int {
            val bitmap = value?.let { text.draw(it, style, maxWidthPx) }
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

        companion object {
            // a line's thicker bar, as the narrow cards of the mockups
            private const val LINE_SEGMENTS = 14
        }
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
