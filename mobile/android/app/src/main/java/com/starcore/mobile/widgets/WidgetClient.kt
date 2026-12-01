package com.starcore.mobile.widgets

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Reads what the widgets draw: GET /api/satellites (every Satellite's published state) and the
 * ui document of each enabled Satellite whose revision changed. Redirects are never followed.
 */
class WidgetClient(private val origin: String, private val token: String) {
    /** How it went, and the snapshot to keep (the previous one when nothing new could be read). */
    fun fetch(previous: Snapshot?, now: Long = System.currentTimeMillis()): Pair<Fetch, Snapshot?> {
        val (code, listing) = try {
            get(WidgetRules.listingUrl(origin))
        } catch (_: Exception) {
            return Fetch.UNREACHABLE to previous
        }
        val outcome = WidgetRules.outcome(code)
        if (outcome != Fetch.OK || listing == null) return (if (outcome == Fetch.OK) Fetch.UNREACHABLE else outcome) to previous

        val known = previous?.let { WidgetRules.revisions(it.listing) } ?: emptyMap()
        val documents = WidgetRules.revisions(listing).mapNotNull { (name, revision) ->
            val kept = previous?.documents?.get(name)
            val document = if (kept != null && known[name] == revision) {
                kept
            } else {
                try {
                    val (status, body) = get(WidgetRules.documentUrl(origin, name))
                    if (WidgetRules.outcome(status) == Fetch.OK) {
                        body?.optJSONObject("document")?.let(WidgetRules::trimDocument) ?: kept
                    } else {
                        kept
                    }
                } catch (_: Exception) {
                    kept
                }
            }
            document?.let { name to it }
        }.toMap()
        return Fetch.OK to Snapshot(now, listing, documents)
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
