package com.starcore.mobile.widgets

import org.json.JSONArray

/** A card's header: a status's label large with its tone's dot, or the widget's title. */
data class Header(val label: String, val tone: String?, val large: Boolean, val value: String?)

/** What a card draws under its header, in order. */
sealed class Part {
    /** Two or three metrics side by side: label, value in Doto, a thin segmented bar. */
    data class Columns(val metrics: List<Row.Metric>) : Part()
    /** One metric: a thicker segmented bar, its label and value under it, and a field beside. */
    data class MetricLine(val metric: Row.Metric, val detail: String?) : Part()
    /** A line of dot chips, each an item's tone and title, as many as fit. */
    data class Chips(val items: List<Row.Item>) : Part()
    /** A grid of dots whose brightness is a level (0 to 1, -1 unlit), the newest at the right. */
    data class Dots(val levels: List<Float>, val rows: Int) : Part()
    data class FieldLine(val field: Row.Field) : Part()
    data class TextLine(val text: String) : Part()
}

/** The mockups' forms (docs/project/android-widgets-design.md, "Drawing"). */
sealed class Form {
    data class Card(val header: Header, val parts: List<Part>) : Form()
    /** One figure on a round glass: in a ring when it has a fraction, else a disc with its icon. */
    data class Round(
        val label: String?,
        val value: String,
        val fraction: Float?,
        val tone: String,
        val under: String?,
        val icon: String?,
    ) : Form()
    /** One row on a fully rounded glass, a thin bar under it when its figure has a fraction. */
    data class Pill(
        val dotTone: String?,
        val icon: String?,
        val label: String?,
        val value: String,
        val end: String?,
        val fraction: Float?,
        val tone: String,
    ) : Form()
}

/** Plans the form a widget is drawn in from its rows, its declared layout and its width. */
object WidgetForm {
    private const val COLUMNS_FROM_CELLS = 4
    private const val MAX_DOTS = 371

    fun plan(model: RenderModel, layout: String, widthDp: Int): Form = when (layout) {
        "round" -> round(model) ?: card(model, widthDp)
        "pill" -> pill(model) ?: card(model, widthDp)
        else -> card(model, widthDp)
    }

    private fun card(model: RenderModel, widthDp: Int): Form.Card {
        val wide = WidgetLayout.cells(widthDp) >= COLUMNS_FROM_CELLS
        val status = model.rows.firstOrNull { it is Row.Status } as Row.Status?
        val rows = if (status != null) model.rows - status else model.rows
        val header = if (status != null) {
            Header(status.label, status.tone, large = true, value = null)
        } else {
            val first = rows.firstOrNull { it is Row.Metric } as Row.Metric?
            Header(model.title, null, large = false, value = if (wide) null else first?.text)
        }
        val parts = mutableListOf<Part>()
        var index = 0
        while (index < rows.size) {
            when (val row = rows[index]) {
                is Row.Metric -> {
                    var end = index
                    while (end < rows.size && rows[end] is Row.Metric) end++
                    val group = rows.subList(index, end).map { it as Row.Metric }
                    if (wide && group.size >= 2) {
                        group.chunked(3).forEach { chunk ->
                            parts += if (chunk.size >= 2) Part.Columns(chunk) else Part.MetricLine(chunk[0], null)
                        }
                        index = end
                    } else {
                        val detail = (rows.getOrNull(index + 1) as? Row.Field)?.text
                        parts += Part.MetricLine(row, detail)
                        index += if (detail != null) 2 else 1
                    }
                }
                is Row.Item, is Row.Status -> {
                    var end = index
                    while (end < rows.size && (rows[end] is Row.Item || rows[end] is Row.Status)) end++
                    parts += Part.Chips(rows.subList(index, end).map { if (it is Row.Status) Row.Item(it.label, it.tone) else it as Row.Item })
                    index = end
                }
                is Row.Field -> { parts += Part.FieldLine(row); index++ }
                is Row.Text -> { parts += Part.TextLine(row.text); index++ }
                is Row.Dots -> { parts += Part.Dots(row.levels, row.rows); index++ }
            }
        }
        return Form.Card(header, parts)
    }

    private fun round(model: RenderModel): Form.Round? {
        val rows = model.rows
        val ringIndex = rows.indexOfFirst { it is Row.Metric && it.fraction != null }
        val index = if (ringIndex >= 0) ringIndex else rows.indexOfFirst { it is Row.Metric || it is Row.Field || it is Row.Status || it is Row.Text }
        if (index < 0) return null
        val under = when (val next = rows.getOrNull(index + 1)) {
            is Row.Field -> "${next.label} ${next.text}".trim()
            is Row.Text -> next.text
            else -> null
        }
        return when (val row = rows[index]) {
            is Row.Metric -> Form.Round(row.label, row.text, row.fraction, row.tone, under, model.icon)
            is Row.Field -> Form.Round(row.label, row.text, null, "neutral", under, model.icon)
            is Row.Status -> Form.Round(null, row.label, null, row.tone, under, model.icon)
            is Row.Text -> Form.Round(null, row.text, null, "neutral", under, model.icon)
            else -> null
        }
    }

    private fun pill(model: RenderModel): Form.Pill? {
        val rows = model.rows
        val index = rows.indexOfFirst { it is Row.Metric || it is Row.Field || it is Row.Status || it is Row.Text }
        if (index < 0) return null
        val end = (rows.drop(index + 1).firstOrNull { it is Row.Field } as Row.Field?)?.text
        return when (val row = rows[index]) {
            is Row.Status -> Form.Pill(row.tone, model.icon, null, row.label, end, null, row.tone)
            is Row.Metric -> Form.Pill(null, model.icon, row.label, row.text, end, row.fraction, row.tone)
            is Row.Field -> Form.Pill(null, model.icon, row.label, row.text, end, null, "neutral")
            is Row.Text -> Form.Pill(null, model.icon, null, row.text, end, null, "neutral")
            else -> null
        }
    }

    /**
     * The brightness of each dot, 0 to 1 (`max` lights fully; without one, the highest value),
     * -1 for a value below zero or not a number; at most 371 (53 weeks), the newest kept.
     */
    fun levels(values: Any?, max: Any?): List<Float> {
        if (values !is JSONArray) return emptyList()
        val numbers = (0 until values.length()).map { (values.opt(it) as? Number)?.toDouble() }.takeLast(MAX_DOTS)
        val top = (max as? Number)?.toDouble()?.takeIf { it > 0 }
            ?: numbers.filterNotNull().filter { it > 0 }.maxOrNull()
            ?: 1.0
        return numbers.map { value ->
            if (value == null || value < 0) -1f else (value / top).coerceAtMost(1.0).toFloat()
        }
    }
}
