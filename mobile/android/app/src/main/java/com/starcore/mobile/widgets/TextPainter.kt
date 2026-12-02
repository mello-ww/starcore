package com.starcore.mobile.widgets

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.TypedValue
import androidx.core.content.res.ResourcesCompat
import com.starcore.mobile.R
import kotlin.math.ceil

/**
 * Draws a widget's text in the app's own fonts, which a launcher never loads (see WidgetText).
 * Each image is alpha only, a quarter of the memory of a colour one, and takes its colour from
 * the ImageView that shows it. Sizes are in sp, so they follow the phone's text size.
 */
class TextPainter(private val context: Context) {
    private val faces = mutableMapOf<Face, Typeface>()

    /** The text in at most `maxWidthPx`, cut with an ellipsis; null when there is nothing to draw. */
    fun draw(text: String, style: TextStyle, maxWidthPx: Int): Bitmap? {
        val shown = WidgetText.shown(text, style)
        if (shown.isBlank() || maxWidthPx <= 0) return null
        val paint = paint(style)
        val width = ceil(paint.measureText(shown)).toInt().coerceIn(1, maxWidthPx)
        val layout = StaticLayout.Builder.obtain(shown, 0, shown.length, paint, width)
            .setMaxLines(style.maxLines)
            .setEllipsize(TextUtils.TruncateAt.END)
            .setIncludePad(false)
            .build()
        val bitmap = Bitmap.createBitmap(width, layout.height.coerceAtLeast(1), Bitmap.Config.ALPHA_8)
        bitmap.density = context.resources.displayMetrics.densityDpi
        layout.draw(Canvas(bitmap))
        return bitmap
    }

    private fun paint(style: TextStyle): TextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = typeface(style.face)
        textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, style.sizeSp, context.resources.displayMetrics)
        letterSpacing = style.letterSpacing
        color = Color.BLACK // only the alpha is kept
    }

    private fun typeface(face: Face): Typeface = faces.getOrPut(face) {
        val font = when (face) {
            Face.MONO -> R.font.space_mono_regular
            Face.GROTESK -> R.font.space_grotesk_regular
            Face.GROTESK_SEMIBOLD -> R.font.space_grotesk_semibold
            Face.DOTO -> R.font.doto_black
        }
        try { ResourcesCompat.getFont(context, font) } catch (_: Exception) { null } ?: Typeface.DEFAULT
    }
}
