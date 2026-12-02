package com.starcore.mobile.widgets

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import com.starcore.mobile.R
import com.starcore.mobile.glyph.GlyphPaths
import kotlin.math.max
import kotlin.math.min

/**
 * The mockups' shapes drawn into images at the widget's own size in px: segmented bars, a ring
 * on a dotted track, a grid of dots, a line of dot chips, a round glass and a Satellite's own icon.
 */
class ShapePainter(private val context: Context, private val text: TextPainter) {
    private val density = context.resources.displayMetrics.density

    /** The glass's frost (res/drawable-nodpi/starcore_widget_grain_tile.png), tiled at the device's pixels. */
    private val grain by lazy {
        val tile = BitmapFactory.decodeResource(context.resources, R.drawable.starcore_widget_grain_tile)
        BitmapShader(tile, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT)
    }

    fun px(dp: Float): Int = (dp * density).toInt().coerceAtLeast(1)

    /** `lit` of `segments` rounded segments in `color`, the rest unlit, across `widthPx`. */
    fun bar(widthPx: Int, heightPx: Int, lit: Int, color: Int, segments: Int = WidgetLayout.SEGMENTS): Bitmap {
        val width = widthPx.coerceAtLeast(segments * 2)
        val bitmap = Bitmap.createBitmap(width, heightPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val gap = max(2f, heightPx / 2f)
        val segment = (width - gap * (segments - 1)) / segments
        for (index in 0 until segments) {
            paint.color = if (index < lit) color else WidgetLayout.UNLIT
            val left = index * (segment + gap)
            canvas.drawRoundRect(RectF(left, 0f, left + segment, heightPx.toFloat()), heightPx / 2f, heightPx / 2f, paint)
        }
        return bitmap
    }

    /**
     * A round glass `sizePx` wide: the glass fill and edge, and - with a fraction - a dotted
     * circular track with an arc of `fraction` in `color` from the top, clockwise, round caps.
     */
    fun round(sizePx: Int, fraction: Float?, color: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val center = sizePx / 2f
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = GLASS_DIM }
        canvas.drawCircle(center, center, center - 1f, fill)
        fill.color = GLASS_TINT
        canvas.drawCircle(center, center, center - 1f, fill)
        canvas.drawCircle(center, center, center - 1f, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = grain })
        val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = max(1f, density)
            this.color = GLASS_EDGE
        }
        canvas.drawCircle(center, center, center - edge.strokeWidth, edge)
        if (fraction != null) {
            val stroke = sizePx * 6f / 120f
            val radius = sizePx * 50f / 120f
            val oval = RectF(center - radius, center - radius, center + radius, center + radius)
            val track = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = stroke
                this.color = TRACK
                pathEffect = DashPathEffect(floatArrayOf(stroke / 3f, stroke * 2f / 3f), 0f)
            }
            canvas.drawCircle(center, center, radius, track)
            if (fraction > 0f) {
                val arc = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    style = Paint.Style.STROKE
                    strokeWidth = stroke
                    strokeCap = Paint.Cap.ROUND
                    this.color = color
                }
                canvas.drawArc(oval, -90f, 360f * fraction.coerceIn(0f, 1f), false, arc)
            }
        }
        return bitmap
    }

    /**
     * A grid of round dots, `rows` high, as many columns as fit `widthPx`, filled column by
     * column with the newest level at the bottom right; a level's brightness is its opacity.
     */
    fun dots(levels: List<Float>, rows: Int, widthPx: Int, color: Int): Bitmap? {
        if (levels.isEmpty()) return null
        val dot = px(9f).toFloat()
        val gap = px(3f).toFloat()
        val columns = max(1, ((widthPx + gap) / (dot + gap)).toInt())
        val shown = levels.takeLast(columns * rows)
        val used = (shown.size + rows - 1) / rows
        val width = (used * (dot + gap) - gap).toInt().coerceAtLeast(1)
        val height = (rows * (dot + gap) - gap).toInt().coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        // the first column may start part way down, so the newest value ends the last column
        val offset = used * rows - shown.size
        shown.forEachIndexed { index, level ->
            val slot = index + offset
            val x = (slot / rows) * (dot + gap) + dot / 2f
            val y = (slot % rows) * (dot + gap) + dot / 2f
            paint.color = if (level <= 0f) WidgetLayout.UNLIT else withAlpha(color, 0.3f + 0.7f * level)
            canvas.drawCircle(x, y, dot / 2f, paint)
        }
        return bitmap
    }

    /** A line of chips - each a dot in its tone and its title - as many as fit `widthPx`. */
    fun chips(items: List<Row.Item>, widthPx: Int, mono: Boolean): Bitmap? {
        val dot = px(5f).toFloat()
        val inner = px(4f).toFloat()
        val between = px(12f).toFloat()
        val labels = items.mapNotNull { item -> text.draw(item.title, WidgetText.CHIP, widthPx)?.let { item to it } }
        if (labels.isEmpty()) return null
        val height = max(dot.toInt(), labels.maxOf { it.second.height })
        val bitmap = Bitmap.createBitmap(widthPx.coerceAtLeast(1), height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        var x = 0f
        for ((item, label) in labels) {
            val needed = dot + inner + label.width
            if (x + needed > widthPx) break
            paint.color = WidgetLayout.dotColor(item.tone, mono)
            canvas.drawCircle(x + dot / 2f, height / 2f, dot / 2f, paint)
            paint.color = WidgetText.CHIP.color
            canvas.drawBitmap(label, x + dot + inner, (height - label.height) / 2f, paint)
            x += needed + between
        }
        return bitmap
    }

    /** A filled dot `sizePx` wide. */
    fun dot(sizePx: Int, color: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).drawCircle(sizePx / 2f, sizePx / 2f, sizePx / 2f, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color })
        return bitmap
    }

    /** A Satellite's own icon, stroked in `color`, `sizePx` square; null when its paths can't be read. */
    fun icon(icon: OwnIcon, sizePx: Int, color: Int): Bitmap? {
        val path = Path()
        for (data in icon.paths) {
            val segments = GlyphPaths.parse(data) ?: return null
            for (segment in segments) {
                when (segment) {
                    is GlyphPaths.Segment.Move -> path.moveTo(segment.x, segment.y)
                    is GlyphPaths.Segment.Line -> path.lineTo(segment.x, segment.y)
                    is GlyphPaths.Segment.Cubic -> path.cubicTo(segment.x1, segment.y1, segment.x2, segment.y2, segment.x, segment.y)
                    GlyphPaths.Segment.Close -> path.close()
                }
            }
        }
        val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val scale = sizePx / BOX
        canvas.scale(scale, scale)
        canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = min(3f, max(0.5f, icon.stroke))
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            this.color = color
        })
        return bitmap
    }

    private fun withAlpha(color: Int, alpha: Float): Int =
        ((alpha.coerceIn(0f, 1f) * 255).toInt() shl 24) or (color and 0x00FFFFFF)

    companion object {
        private const val BOX = 24f
        // the glass of starcore_widget_glass.xml: black at 60% under white at 8%, a 13% edge, then the grain
        private const val GLASS_DIM = 0x99000000.toInt()
        private const val GLASS_TINT = 0x14FFFFFF
        private const val GLASS_EDGE = 0x21FFFFFF
        private const val TRACK = 0x29FFFFFF
    }
}
