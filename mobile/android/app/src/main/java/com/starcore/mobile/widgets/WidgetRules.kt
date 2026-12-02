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

/** The last good answer: the listing (with every Satellite's published state) and the ui documents, by name. */
data class Snapshot(val at: Long, val listing: JSONObject, val documents: Map<String, JSONObject>) {
    fun toJson(): JSONObject = JSONObject()
        .put("at", at)
        .put("listing", listing)
        .put("documents", JSONObject().also { out -> documents.forEach { (name, document) -> out.put(name, document) } })

    companion object {
        fun fromJson(json: JSONObject): Snapshot? {
            val listing = json.optJSONObject("listing") ?: return null
            val documents = json.optJSONObject("documents") ?: JSONObject()
            return Snapshot(
                at = json.optLong("at"),
                listing = listing,
                documents = documents.keys().asSequence().mapNotNull { name -> documents.optJSONObject(name)?.let { name to it } }.toMap(),
            )
        }
    }
}

/** How the last refresh went. */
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
    data class Ready(val model: RenderModel, val stale: Boolean, val at: Long) : ViewState()
}

object WidgetRules {
    fun listingUrl(origin: String): String = "$origin/api/satellites"

    fun documentUrl(origin: String, satellite: String): String = "$origin/api/satellites/${SyncRules.encode(satellite)}/ui"

    /**
     * What is kept of a ui document: its `widgets` alone (an empty list when it has none, so an
     * unchanged revision is not fetched again). Whole documents can be large and are read at
     * every redraw.
     */
    fun trimDocument(document: JSONObject): JSONObject =
        JSONObject().put("widgets", document.optJSONArray("widgets") ?: org.json.JSONArray())

    /** A refused session means signing in again; anything else that is not a success (redirects included) is "unreachable". */
    fun outcome(code: Int): Fetch = when (code) {
        in 200..299 -> Fetch.OK
        401, 403 -> Fetch.SIGNED_OUT
        else -> Fetch.UNREACHABLE
    }

    /** The ui revision of every enabled Satellite that has a declarative interface. */
    fun revisions(listing: JSONObject): Map<String, String> {
        val satellites = listing.optJSONArray("satellites") ?: return emptyMap()
        return (0 until satellites.length()).mapNotNull { index ->
            val satellite = satellites.optJSONObject(index) ?: return@mapNotNull null
            val name = satellite.optString("name").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            if (!satellite.optBoolean("enabled")) return@mapNotNull null
            val revision = satellite.optJSONObject("ui")?.optString("revision")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            name to revision
        }.toMap()
    }

    /** Every widget the person can put on the home screen: those of enabled Satellites. */
    fun available(snapshot: Snapshot): List<WidgetDecl> =
        revisions(snapshot.listing).keys.sorted().flatMap { name ->
            snapshot.documents[name]?.let { WidgetModel.parseWidgets(name, it) } ?: emptyList()
        }

    private fun entry(listing: JSONObject, name: String): JSONObject? {
        val satellites = listing.optJSONArray("satellites") ?: return null
        return (0 until satellites.length()).mapNotNull { satellites.optJSONObject(it) }.firstOrNull { it.optString("name") == name }
    }

    /**
     * Whether the app should ask the server for a widget credential: none held for this server,
     * the app's session handed over before widgets had their own, a refused one, or a server that
     * was full the last time.
     */
    fun needsCredential(heldOrigin: String?, widgetCredential: Boolean, last: Fetch, origin: String): Boolean =
        heldOrigin != origin || !widgetCredential || last == Fetch.SIGNED_OUT || last == Fetch.FULL

    fun view(config: InstanceConfig?, snapshot: Snapshot?, last: Fetch): ViewState {
        if (last == Fetch.SIGNED_OUT) return ViewState.SignedOut
        if (last == Fetch.FULL) return ViewState.Full
        if (snapshot == null) return ViewState.Waiting
        if (config == null) return ViewState.Unavailable
        val satellite = entry(snapshot.listing, config.satellite)?.takeIf { it.optBoolean("enabled") } ?: return ViewState.Unavailable
        val decl = snapshot.documents[config.satellite]
            ?.let { WidgetModel.parseWidgets(config.satellite, it) }
            ?.firstOrNull { it.id == config.widgetId }
            ?: return ViewState.Unavailable
        val model = WidgetModel.bind(decl, satellite.opt("state"))
        return ViewState.Ready(model, stale = last == Fetch.UNREACHABLE, at = snapshot.at)
    }
}
