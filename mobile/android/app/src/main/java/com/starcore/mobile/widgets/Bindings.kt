package com.starcore.mobile.widgets

import org.json.JSONArray
import org.json.JSONObject

/** What a binding can reach ("Bindings" in docs/reference/ui-contract.md). A widget only has `data`. */
class Scope(
    val data: Any? = null,
    val page: Any? = null,
    val params: Any? = null,
    val value: Any? = null,
    val form: Any? = null,
    val state: Any? = null,
    val sources: Any? = null,
)

/**
 * Resolves bindings (`$.a.b`, `$`, `$page.a`, `$$literal`...) the way every client does,
 * checked against contracts/ui/fixtures/bindings.json. A missing value resolves to null;
 * there is no expression language.
 */
object Bindings {
    fun resolve(expr: Any?, scope: Scope): Any? = when (expr) {
        null, JSONObject.NULL -> null
        is JSONObject -> JSONObject().also { out ->
            for (key in expr.keys()) out.put(key, resolve(expr.opt(key), scope) ?: JSONObject.NULL)
        }
        is JSONArray -> JSONArray().also { out ->
            for (index in 0 until expr.length()) out.put(resolve(expr.opt(index), scope) ?: JSONObject.NULL)
        }
        is String -> resolveText(expr, scope)
        else -> expr
    }

    private fun resolveText(expr: String, scope: Scope): Any? {
        if (!expr.startsWith("$")) return expr
        if (expr.startsWith("$$")) return expr.substring(1)
        if (expr == "$") return plain(scope.data)
        if (expr.startsWith("$.")) return path(scope.data, expr.substring(2))
        val dot = expr.indexOf('.')
        val root = if (dot < 0) expr.substring(1) else expr.substring(1, dot)
        val base = when (root) {
            "page" -> scope.page
            "params" -> scope.params
            "value" -> scope.value
            "form" -> scope.form
            "state" -> scope.state
            "sources" -> scope.sources
            else -> return null
        }
        return if (dot < 0) plain(base) else path(base, expr.substring(dot + 1))
    }

    private fun path(base: Any?, path: String): Any? {
        var current = plain(base)
        for (segment in path.split('.')) {
            val here = current
            current = when (here) {
                is JSONObject -> plain(here.opt(segment))
                is JSONArray -> segment.toIntOrNull()?.let { plain(here.opt(it)) }
                else -> return null
            }
        }
        return current
    }

    private fun plain(value: Any?): Any? = if (value == JSONObject.NULL) null else value
}
