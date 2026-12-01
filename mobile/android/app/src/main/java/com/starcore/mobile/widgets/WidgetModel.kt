package com.starcore.mobile.widgets

import org.json.JSONArray
import org.json.JSONObject

/** One widget a Satellite declares in its ui.json (`widgets`, UI contract 1.1). */
data class WidgetDecl(
    val satellite: String,
    val id: String,
    val title: String,
    val icon: String?,
    val navigate: String?,
    val source: String?,
    val blocks: List<JSONObject>,
)

/** A line the home screen widget draws. Tones are `neutral`, `ok`, `warn` or `danger`. */
sealed class Row {
    data class Status(val label: String, val tone: String, val detail: String?) : Row()
    data class Metric(val label: String, val text: String, val fraction: Float?, val tone: String) : Row()
    data class Field(val label: String, val text: String) : Row()
    data class Text(val text: String) : Row()
    data class Item(val title: String, val tone: String?) : Row()
}

data class RenderModel(val title: String, val icon: String?, val navigate: String?, val rows: List<Row>)

/**
 * Turns a declared widget and the state its Satellite publishes into rows to draw. Knows the
 * contract's blocks, never a Satellite: a block type a widget cannot show is left out.
 */
object WidgetModel {
    private val TONES = setOf("neutral", "ok", "warn", "danger")

    fun parseWidgets(satellite: String, document: JSONObject): List<WidgetDecl> {
        val widgets = document.optJSONArray("widgets") ?: return emptyList()
        return (0 until widgets.length()).mapNotNull { index ->
            val widget = widgets.optJSONObject(index) ?: return@mapNotNull null
            val id = text(widget, "id") ?: return@mapNotNull null
            val blocks = widget.optJSONArray("blocks") ?: JSONArray()
            WidgetDecl(
                satellite = satellite,
                id = id,
                title = text(widget, "title") ?: id,
                icon = text(widget, "icon"),
                navigate = widget.optJSONObject("action")?.let { text(it, "navigate") },
                source = text(widget, "source"),
                blocks = (0 until blocks.length()).mapNotNull { blocks.optJSONObject(it) },
            )
        }
    }

    fun bind(decl: WidgetDecl, state: Any?): RenderModel {
        val scope = Scope(data = state)
        val rows = decl.blocks.flatMap { block -> rows(block, scope) }
        return RenderModel(decl.title, decl.icon, decl.navigate, rows)
    }

    private fun rows(block: JSONObject, scope: Scope): List<Row> {
        if (block.has("visible") && !WidgetFormat.visible(Bindings.resolve(block.opt("visible"), scope))) return emptyList()
        fun value(key: String) = Bindings.resolve(block.opt(key), scope)
        fun shown(key: String) = WidgetFormat.format(value(key), text(block, "format"), text(block, "unit"))
        return when (block.optString("type")) {
            "status" -> listOf(Row.Status(shown("label"), tone(value("tone")), value("detail")?.let { WidgetFormat.format(it) }))
            "metric" -> listOf(Row.Metric(WidgetFormat.format(value("label")), shown("value"), fraction(value("value"), value("max")), tone(value("tone"))))
            "field" -> listOf(Row.Field(WidgetFormat.format(value("label")), shown("value")))
            "text" -> listOf(Row.Text(WidgetFormat.format(value("text"))))
            "list" -> items(value("items"), block.optJSONObject("item"))
            else -> emptyList()
        }
    }

    private fun items(items: Any?, item: JSONObject?): List<Row> {
        if (items !is JSONArray || item == null) return emptyList()
        return (0 until items.length()).map { index ->
            val scope = Scope(data = items.opt(index))
            Row.Item(
                title = WidgetFormat.format(Bindings.resolve(item.opt("title"), scope)),
                tone = (Bindings.resolve(item.opt("tone"), scope) as? String)?.takeIf { it in TONES },
            )
        }
    }

    private fun fraction(value: Any?, max: Any?): Float? {
        val amount = (value as? Number)?.toDouble() ?: return null
        val top = (max as? Number)?.toDouble()?.takeIf { it > 0 } ?: return null
        return (amount / top).coerceIn(0.0, 1.0).toFloat()
    }

    private fun tone(value: Any?): String = (value as? String)?.takeIf { it in TONES } ?: "neutral"

    private fun text(obj: JSONObject, key: String): String? =
        if (obj.has(key) && !obj.isNull(key)) obj.optString(key).takeIf { it.isNotEmpty() } else null
}
