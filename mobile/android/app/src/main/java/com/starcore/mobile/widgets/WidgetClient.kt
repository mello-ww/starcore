package com.starcore.mobile.widgets

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Reads what the widgets draw, with the widget credential: GET /api/android-widgets (every
 * enabled Satellite's home screen widgets and published state), then the own source of each
 * placed widget that has one. Redirects are never followed.
 */
class WidgetClient(private val origin: String, private val token: String) {
    /**
     * How it went, and the snapshot to keep (the previous one when nothing new could be read).
     * `placed` holds the "<satellite>/<widget id>" of the widgets on the home screen: only their
     * sources are read, and a source that fails keeps what it answered before.
     */
    fun fetch(previous: Snapshot?, placed: Set<String>, now: Long = System.currentTimeMillis()): Pair<Fetch, Snapshot?> {
        val (code, catalog) = try {
            get(WidgetRules.catalogUrl(origin))
        } catch (_: Exception) {
            return Fetch.UNREACHABLE to previous
        }
        val outcome = WidgetRules.outcome(code)
        if (outcome != Fetch.OK || catalog == null) return (if (outcome == Fetch.OK) Fetch.UNREACHABLE else outcome) to previous

        val sources = mutableMapOf<String, JSONObject>()
        for (decl in WidgetModel.parseCatalog(catalog)) {
            val route = decl.source ?: continue
            val key = WidgetRules.sourceKey(decl.satellite, decl.id)
            if (key !in placed) continue
            val url = WidgetRules.sourceUrl(origin, decl.satellite, route, WidgetRules.state(catalog, decl.satellite))
            val fresh = url?.let {
                try {
                    val (status, body) = get(it)
                    body.takeIf { WidgetRules.outcome(status) == Fetch.OK }
                } catch (_: Exception) {
                    null
                }
            }
            (fresh ?: previous?.sources?.get(key))?.let { sources[key] = it }
        }
        return Fetch.OK to Snapshot(now, catalog, sources)
    }

    private fun get(url: String): Pair<Int, JSONObject?> {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            connectTimeout = 10_000
            readTimeout = 15_000
            useCaches = false
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "application/json")
        }
        try {
            val code = connection.responseCode
            val stream = if (code >= 400) connection.errorStream else connection.inputStream
            val text = stream?.use { it.readBytes().toString(Charsets.UTF_8) }
            val body = try { if (text.isNullOrBlank()) null else JSONObject(text) } catch (_: Exception) { null }
            return code to body
        } finally {
            connection.disconnect()
        }
    }
}
