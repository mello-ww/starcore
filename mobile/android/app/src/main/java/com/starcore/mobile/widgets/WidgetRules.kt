package com.starcore.mobile.widgets

import com.starcore.mobile.sync.SyncRules
import org.json.JSONObject

/** What one widget on the home screen shows: a Satellite's declared widget, in colour or black and white. */
data class InstanceConfig(val satellite: String, val widgetId: String, val mono: Boolean) {
    fun toJson(): JSONObject = JSONObject().put("satellite", satellite).put("widget", widgetId).put("mono", mono)

    companion object {
        fun fromJson(json: JSONObject): InstanceConfig? {
            val satellite = json.optString("satellite").takeIf { it.isNotEmpty() } ?: return null
            val widget = json.optString("widget").takeIf { it.isNotEmpty() } ?: return null
            return InstanceConfig(satellite, widget, json.optBoolean("mono"))
        }
    }
}

/**
 * The last good answer: the endpoint's (every Satellite's home screen widgets and published
 * state) and the answer of each placed widget's own source, by "<satellite>/<widget id>".
 */
data class Snapshot(val at: Long, val catalog: JSONObject, val sources: Map<String, JSONObject>) {
    fun toJson(): JSONObject = JSONObject()
        .put("at", at)
        .put("catalog", catalog)
        .put("sources", JSONObject().also { out -> sources.forEach { (key, data) -> out.put(key, data) } })

    companion object {
        fun fromJson(json: JSONObject): Snapshot? {
            val catalog = json.optJSONObject("catalog") ?: return null
            val sources = json.optJSONObject("sources") ?: JSONObject()
            return Snapshot(
                at = json.optLong("at"),
                catalog = catalog,
                sources = sources.keys().asSequence().mapNotNull { key -> sources.optJSONObject(key)?.let { key to it } }.toMap(),
            )
        }
    }
}

/** A Satellite's own icon: path data in a 24-unit box (absolute M, L, C, Z), stroked `stroke` wide. */
data class OwnIcon(val paths: List<String>, val stroke: Float)

/** How the last read went: FULL is the server refusing one more device credential. */
enum class Fetch { OK, SIGNED_OUT, UNREACHABLE, FULL }

/** What one widget shows right now. */
sealed class ViewState {
    /** Nothing fetched yet. */
    object Waiting : ViewState()
    /** The session ended: the app has to be opened to sign in again. */
    object SignedOut : ViewState()
    /** Its Satellite is off or no longer declares this widget. */
    object Unavailable : ViewState()
    /** The server already has as many devices as it allows. */
    object Full : ViewState()
    /** `stale`: the server could not be reached, this is the state from `at`. */
    data class Ready(val model: RenderModel, val stale: Boolean, val at: Long) : ViewState() {
        val layout: String get() = model.layout
    }
}

object WidgetRules {
    fun catalogUrl(origin: String): String = "$origin/api/android-widgets"

    fun sourceKey(satellite: String, widgetId: String): String = "$satellite/$widgetId"

    /**
     * The address of a widget's own source: its route below the Satellite, each `{binding}`
     * resolved against the Satellite's published state and URL-encoded; null when one is missing.
     */
    fun sourceUrl(origin: String, satellite: String, route: String, state: Any?): String? {
        val scope = Scope(data = state)
        val path = StringBuilder()
        var index = 0
        for (match in BINDING.findAll(route)) {
            path.append(route, index, match.range.first)
            val value = Bindings.resolve(match.groupValues[1], scope) ?: return null
            path.append(SyncRules.encode(plain(value)))
            index = match.range.last + 1
        }
        path.append(route.substring(index))
        return "$origin/api/satellites/${SyncRules.encode(satellite)}/$path"
    }

    private val BINDING = Regex("\\{([^{}]*)\\}")

    private fun plain(value: Any): String = when (value) {
        is Double -> if (value % 1.0 == 0.0) value.toLong().toString() else value.toString()
        is Float -> if (value % 1f == 0f) value.toLong().toString() else value.toString()
        else -> value.toString()
    }

    /** A Satellite's own icon by name, from the endpoint's answer; null for a shared icon or none. */
    fun ownIcon(catalog: JSONObject, satellite: String, name: String?): OwnIcon? {
        if (name == null) return null
        val icon = entry(catalog, satellite)?.optJSONObject("icons")?.optJSONObject(name) ?: return null
        val paths = icon.optJSONArray("paths") ?: return null
        val list = (0 until paths.length()).mapNotNull { paths.optString(it).takeIf { path -> path.isNotEmpty() } }
        if (list.isEmpty()) return null
        return OwnIcon(list, icon.optDouble("stroke", 2.0).toFloat())
    }

    /** The state a Satellite of the endpoint's answer publishes. */
    fun state(catalog: JSONObject, satellite: String): Any? = entry(catalog, satellite)?.opt("state")

    /** A refused session means signing in again; anything else that is not a success (redirects included) is "unreachable". */
    fun outcome(code: Int): Fetch = when (code) {
        in 200..299 -> Fetch.OK
        401, 403 -> Fetch.SIGNED_OUT
        else -> Fetch.UNREACHABLE
    }

    /** Every widget the person can put on the home screen: those the enabled Satellites declare. */
    fun available(snapshot: Snapshot): List<WidgetDecl> = WidgetModel.parseCatalog(snapshot.catalog)

    private fun entry(catalog: JSONObject, name: String): JSONObject? {
        val satellites = catalog.optJSONArray("satellites") ?: return null
        return (0 until satellites.length()).mapNotNull { satellites.optJSONObject(it) }.firstOrNull { it.optString("name") == name }
    }

    /**
     * Whether the app should ask the server for a widget credential: none held for this server,
     * the app's session handed over before widgets had their own, a refused one, or a server that
     * was full the last time.
     */
    fun needsCredential(heldOrigin: String?, widgetCredential: Boolean, last: Fetch, origin: String): Boolean =
        heldOrigin != origin || !widgetCredential || last == Fetch.SIGNED_OUT || last == Fetch.FULL

    /**
     * Whether forgetting the server at `address` (its origin `origin`, null when the address is
     * not one) is forgetting the one the widgets read, `heldOrigin`: always without an address,
     * otherwise only that very server, so signing out of one server, or removing it, never
     * empties a widget that reads another.
     */
    fun reads(heldOrigin: String?, address: String?, origin: String?): Boolean =
        address == null || (origin != null && origin == heldOrigin)

    fun view(config: InstanceConfig?, snapshot: Snapshot?, last: Fetch): ViewState {
        if (last == Fetch.SIGNED_OUT) return ViewState.SignedOut
        if (last == Fetch.FULL) return ViewState.Full
        if (snapshot == null) return ViewState.Waiting
        if (config == null) return ViewState.Unavailable
        val satellite = entry(snapshot.catalog, config.satellite) ?: return ViewState.Unavailable
        val decl = WidgetModel.parseWidgets(config.satellite, satellite).firstOrNull { it.id == config.widgetId }
            ?: return ViewState.Unavailable
        val data = if (decl.source != null) {
            snapshot.sources[sourceKey(config.satellite, config.widgetId)] ?: return ViewState.Waiting
        } else {
            satellite.opt("state")
        }
        val model = WidgetModel.bind(decl, data)
        return ViewState.Ready(model, stale = last == Fetch.UNREACHABLE, at = snapshot.at)
    }
}
