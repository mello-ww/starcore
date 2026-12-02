package com.starcore.mobile.widgets

import java.util.Locale

/** The typefaces a widget's text is drawn in (res/font, OFL). */
enum class Face { MONO, GROTESK, GROTESK_SEMIBOLD, DOTO }

/** How one kind of widget text looks: its face, size in sp, colour, tracking in em, capitals, lines. */
data class TextStyle(
    val face: Face,
    val sizeSp: Float,
    val color: Int,
    val letterSpacing: Float = 0f,
    val caps: Boolean = false,
    val maxLines: Int = 1,
)

/**
 * A widget's text is drawn into images by the app: a launcher inflates a widget's views in a
 * restricted context, where a TextView never loads the app's own fonts and falls back to the
 * system's. These are the styles of the mockups, and the widths the text is fitted into.
 */
object WidgetText {
    private const val GREY = 0xFFA6A8B1.toInt()
    private const val WHITE = 0xFFFFFFFF.toInt()
    private const val PADDING_DP = 32 // 16 dp on each side, starcore_widget.xml
    private const val MIN_WIDTH_DP = 180 // starcore_widget_info.xml

    val TITLE = TextStyle(Face.MONO, 10f, GREY, letterSpacing = 0.12f, caps = true)
    val STALE = TextStyle(Face.MONO, 9f, WidgetLayout.WARN)
    val MESSAGE = TextStyle(Face.GROTESK, 13f, GREY, maxLines = 3)
    val LABEL = TextStyle(Face.MONO, 10f, GREY, letterSpacing = 0.12f, caps = true)
    val METRIC_VALUE = TextStyle(Face.DOTO, 20f, WHITE)
    val FIELD_VALUE = TextStyle(Face.MONO, 12f, WHITE)
    val STATUS_LABEL = TextStyle(Face.GROTESK_SEMIBOLD, 15f, WHITE)
    val STATUS_DETAIL = TextStyle(Face.MONO, 10f, GREY)
    val TEXT = TextStyle(Face.GROTESK, 13f, GREY)
    val ITEM = TextStyle(Face.GROTESK, 13f, WidgetLayout.INK)

    // the mockups' forms (WidgetForm)
    val HEADER_LARGE = TextStyle(Face.GROTESK_SEMIBOLD, 15f, WHITE)
    val COLUMN_VALUE = TextStyle(Face.DOTO, 22f, WHITE)
    val ROUND_VALUE = TextStyle(Face.DOTO, 30f, WHITE)
    val DISC_VALUE = TextStyle(Face.DOTO, 40f, WHITE)
    val PILL_VALUE = TextStyle(Face.DOTO, 22f, WHITE)
    val SMALL_LABEL = TextStyle(Face.MONO, 9f, GREY, letterSpacing = 0.1f, caps = true)
    val CHIP = TextStyle(Face.MONO, 9f, GREY, letterSpacing = 0.08f, caps = true)

    /** The text as drawn: capitals the same in every language, as `textAllCaps` did. */
    fun shown(text: String, style: TextStyle): String = if (style.caps) text.uppercase(Locale.ROOT) else text

    /** What a row's label may take next to its value. */
    fun labelWidth(contentPx: Int, valuePx: Int, gapPx: Int): Int = (contentPx - valuePx - gapPx).coerceAtLeast(0)

    /** The width inside the glass, from the width the launcher gives (0 when it gives none). */
    fun contentWidthDp(widgetWidthDp: Int): Int = (widgetWidthDp.takeIf { it > 0 } ?: MIN_WIDTH_DP) - PADDING_DP
}
