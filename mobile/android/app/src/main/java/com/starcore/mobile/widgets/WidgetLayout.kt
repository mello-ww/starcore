package com.starcore.mobile.widgets

import kotlin.math.roundToInt

/**
 * The home screen widget's layout decisions, apart from Android: which rows fit, how many bar
 * segments are lit, which colour a tone takes (the app's own: src/satellites/ui/UiBlocks.tsx),
 * and what a widget says when it has nothing to show.
 */
object WidgetLayout {
    const val SEGMENTS = 12

    const val INK = 0xFFE6E7EB.toInt()
    const val MUTED = 0xFF8B8F9A.toInt()
    const val OK = INK
    const val WARN = 0xFFF0B43C.toInt()
    const val DANGER = 0xFFEE444B.toInt()
    const val UNLIT = 0x2EFFFFFF

    private const val CHROME_DP = 56 // header and padding
    // a cell of the launcher's 5-column grid, in dp (a 1080 px wide screen at 2.34375 px per dp)
    private const val CELL_DP = 85f

    /** How many launcher cells a width in dp spans, at least one. */
    fun cells(widthDp: Int): Int = (widthDp / CELL_DP).roundToInt().coerceAtLeast(1)

    private fun heightOf(row: Row): Int = when (row) {
        is Row.Status -> 28
        is Row.Metric -> 34
        is Row.Dots -> 13 * row.rows
        else -> 22
    }

    /**
     * The first rows that fit in `heightDp`, never fewer than one. Rows grow with the phone's
     * text size (`textScale`) and never shrink below their layout's height.
     */
    fun fit(rows: List<Row>, heightDp: Int, textScale: Float = 1f): List<Row> {
        val scale = textScale.coerceAtLeast(1f)
        var left = (heightDp - CHROME_DP).toFloat()
        val kept = rows.takeWhile { row ->
            left -= heightOf(row) * scale
            left >= 0f
        }
        return if (kept.isEmpty()) rows.take(1) else kept
    }

    /** Lit segments of a bar: none for zero, at least one for any use. */
    fun segments(fraction: Float, count: Int = SEGMENTS): Int {
        if (fraction <= 0f) return 0
        return (fraction * count).roundToInt().coerceIn(1, count)
    }

    /** A metric's bar carries severity, not identity: neutral until `warn` or `danger`. */
    fun barColor(tone: String): Int = when (tone) {
        "warn" -> WARN
        "danger" -> DANGER
        else -> INK
    }

    /** A state dot. Warnings and dangers keep their colour in black and white: it means something. */
    fun dotColor(tone: String?, mono: Boolean): Int = when (tone) {
        "warn" -> WARN
        "danger" -> DANGER
        "ok" -> if (mono) INK else OK
        else -> MUTED
    }

    fun accentColor(accent: Int, mono: Boolean): Int = if (mono) INK else accent

    fun message(view: ViewState): String? = when (view) {
        ViewState.Waiting -> "Waiting for StarCore"
        ViewState.SignedOut -> "Open StarCore to sign in again"
        ViewState.Unavailable -> "Not available - tap to choose again"
        ViewState.Full -> "StarCore allows no more devices"
        is ViewState.Ready -> null
    }

    fun staleLabel(view: ViewState.Ready, nowMillis: Long = System.currentTimeMillis()): String? {
        if (!view.stale) return null
        val age = WidgetFormat.format(view.at / 1000.0, "relative", nowSeconds = nowMillis / 1000.0)
        return "not up to date · $age"
    }
}
