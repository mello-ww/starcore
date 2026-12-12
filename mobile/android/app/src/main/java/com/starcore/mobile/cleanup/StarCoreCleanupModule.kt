package com.starcore.mobile.cleanup

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.util.Size
import androidx.annotation.RequiresApi
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.uimanager.ViewManager
import com.starcore.mobile.sync.CleanupConfig
import com.starcore.mobile.sync.IndexedItem
import com.starcore.mobile.sync.MediaAccess
import com.starcore.mobile.sync.MediaScanner
import com.starcore.mobile.sync.SyncClient
import com.starcore.mobile.sync.SyncConfig
import com.starcore.mobile.sync.SyncIndex
import com.starcore.mobile.sync.SyncRules
import com.starcore.mobile.sync.SyncStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * The app's clean-up of the phone's backed-up media (client capability device.media-cleanup),
 * for the clean-up screen (src/cleanup/). It lists what the backup's index marks done and the
 * phone still has unchanged, under a media.cleanup provider's rules, and deletes what the
 * person ticked - only what it listed, only what the media.sync provider answers `held` for
 * right before, and only through the system's own confirmation (MediaStore.createDeleteRequest).
 * Nothing here knows a Satellite: the providers' names and routes come from the catalog, and
 * the backup's own settings say where `held` is asked.
 */
class StarCoreCleanupModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), ActivityEventListener {
    private val executor = Executors.newSingleThreadExecutor()
    private val thumbnails = Executors.newFixedThreadPool(2)
    private val store by lazy { SyncStore(reactApplicationContext) }

    /** What the last `candidates` call listed, per server: the only items `delete` takes, under
     * the digest they were listed with. */
    private val listed = HashMap<String, Map<Long, IndexedItem>>()

    /** The deletion waiting for the system's confirmation. */
    private class Deletion(val promise: Promise, val server: String, val excluded: Set<String>, val kept: Kept)

    @Volatile
    private var deleting: Deletion? = null

    @Volatile
    private var busy = false

    init {
        context.addActivityEventListener(this)
    }

    override fun getName() = "StarCoreCleanup"

    override fun getConstants(): Map<String, Any> = mapOf(
        // MediaStore.createDeleteRequest, the system's confirmation, is Android 11's
        "canDelete" to (Build.VERSION.SDK_INT >= 30),
        "maxDelete" to MAX_DELETE,
    )

    private fun background(promise: Promise, work: () -> Any?) {
        executor.execute {
            try {
                promise.resolve(work())
            } catch (refused: Refused) {
                promise.reject(refused.code, refused.message)
            } catch (error: Exception) {
                promise.reject("cleanup", error.message ?: "the clean-up failed", error)
            }
        }
    }

    private class Refused(val code: String, message: String) : Exception(message)

    private fun config(server: String): SyncConfig =
        store.config(server) ?: throw Refused("setup", "this server has no backup")

    /** The backed-up media the phone still has as they were backed up, in the folders chosen
     * for the backup. Read only: the backup's index is left as it is. */
    private fun current(server: String, config: SyncConfig): Map<Long, IndexedItem> {
        val scanned = MediaScanner.scan(reactApplicationContext, config.excluded)
        val indexed = SyncIndex(reactApplicationContext, server).use { it.backedUp() }
        return CleanupRules.current(indexed, scanned)
    }

    /** What the screen may list under `rules` (a media.cleanup provider's answer, bounded here):
     * {access, rules: {kinds, minBytes, keepDays}, items: [{id, name, folder, kind, size, taken}],
     * count, bytes}, largest first. `items` holds at most MAX_LISTED; count and bytes are of all. */
    @ReactMethod
    fun candidates(server: String, rules: ReadableMap, promise: Promise) = background(promise) {
        val config = config(server)
        val access = MediaScanner.access(reactApplicationContext)
        val bounded = CleanupRules.rules(JSONObject(rules.toHashMap() as Map<*, *>))
        val all = if (access == MediaAccess.NONE) emptyList()
            else CleanupRules.candidates(current(server, config).values.toList(), bounded, System.currentTimeMillis() / 1000)
        val shown = all.take(MAX_LISTED)
        synchronized(listed) { listed[server] = shown.associateBy { it.id } }
        Arguments.createMap().apply {
            putString("access", access.code)
            putMap("rules", Arguments.createMap().apply {
                putArray("kinds", Arguments.createArray().apply { bounded.kinds.sorted().reversed().forEach { pushString(it) } })
                putDouble("minBytes", bounded.minBytes.toDouble())
                putInt("keepDays", bounded.keepDays)
            })
            putArray("items", Arguments.createArray().apply {
                shown.forEach { item ->
                    pushMap(Arguments.createMap().apply {
                        putString("id", item.id.toString())
                        putString("name", item.name)
                        putString("folder", item.bucket.ifEmpty { item.folder })
                        putString("kind", item.kind)
                        putDouble("size", item.size.toDouble())
                        putDouble("taken", (item.taken ?: item.modified).toDouble())
                    })
                }
            })
            putInt("count", all.size)
            putDouble("bytes", all.sumOf { it.size }.toDouble())
        }
    }

    /** Turns the storage summary on for a server that has a backup: {satellite, routes: {rules,
     * report}, token, sessionId}, a media.cleanup provider from the catalog and a device
     * credential limited to it. A first summary goes at once. Resolves as reportState. */
    @ReactMethod
    fun enableReport(server: String, options: ReadableMap, promise: Promise) = background(promise) {
        val config = config(server)
        val satellite = options.getString("satellite") ?: ""
        val routes = options.getMap("routes") ?: throw IllegalArgumentException("routes are missing")
        val rules = routes.getString("rules") ?: ""
        val report = routes.getString("report") ?: ""
        if (!SyncRules.validRoute(satellite, rules) || !SyncRules.validRoute(satellite, report)) {
            throw IllegalArgumentException("the provider's operations are invalid")
        }
        val token = options.getString("token")?.takeIf { it.isNotBlank() }
            ?: throw IllegalArgumentException("the credential is missing")
        val sessionId = if (options.hasKey("sessionId")) options.getString("sessionId") else null
        store.saveCleanup(server, CleanupConfig(satellite, rules, report, sessionId), token)
        CleanupReport(reactApplicationContext, store, config).sendIfDue(System.currentTimeMillis())
        reportState(server)
    }

    /** Turns the summary off. Resolves the session id of its credential, for the app to revoke. */
    @ReactMethod
    fun disableReport(server: String, promise: Promise) = background(promise) { store.forgetCleanup(server) }

    /** {enabled, sentAt}: whether a summary is sent, and when the last one went through. */
    @ReactMethod
    fun reportState(server: String, promise: Promise) = background(promise) { reportState(server) }

    private fun reportState(server: String): WritableMap = Arguments.createMap().apply {
        putBoolean("enabled", store.cleanup(server) != null && store.cleanupToken(server) != null)
        putDouble("sentAt", store.cleanupSentAt(server).toDouble())
    }

    /** A small picture of a listed item, as a file:// URI in the app's cache, or null when the
     * phone can't make one. */
    @ReactMethod
    fun thumbnail(server: String, id: String, promise: Promise) {
        thumbnails.execute {
            try {
                val item = id.toLongOrNull()?.let { synchronized(listed) { listed[server]?.get(it) } }
                if (item == null || Build.VERSION.SDK_INT < 29) {
                    promise.resolve(null)
                    return@execute
                }
                val folder = File(reactApplicationContext.cacheDir, THUMBNAILS).apply { mkdirs() }
                val file = File(folder, "${item.id}.jpg")
                if (!file.isFile) {
                    val bitmap = reactApplicationContext.contentResolver
                        .loadThumbnail(Uri.parse(item.uri), Size(THUMBNAIL_SIZE, THUMBNAIL_SIZE), null)
                    file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 80, it) }
                    bitmap.recycle()
                }
                promise.resolve(Uri.fromFile(file).toString())
            } catch (_: Exception) {
                promise.resolve(null)
            }
        }
    }

    /** Removes the pictures `thumbnail` made (leaving the screen). */
    @ReactMethod
    fun clearThumbnails(promise: Promise) {
        thumbnails.execute {
            File(reactApplicationContext.cacheDir, THUMBNAILS).listFiles()?.forEach { it.delete() }
            promise.resolve(null)
        }
    }

    /**
     * Deletes the ticked items (`ids`, of the last `candidates`) from the phone, and resolves
     * {deleted, bytes, changed, notHeld, cancelled}. `heldRoute` is the backup provider's `held`
     * operation, asked with the backup's own credential on the backup's own origin.
     *
     * An item goes only when all of this holds: it was listed; a fresh scan still finds it as
     * it was backed up; the provider answers `held` for its digest now (one failed call and
     * nothing is deleted, whatever the other calls answered); and the person accepts the
     * system's confirmation. Rejects "unsupported" before Android 11, "busy" while another
     * deletion waits, "setup" without a backup, "server" when `held` could not be asked.
     */
    @ReactMethod
    fun delete(server: String, ids: ReadableArray, heldRoute: String, promise: Promise) {
        if (Build.VERSION.SDK_INT < 30) {
            promise.reject("unsupported", "deleting needs Android 11")
            return
        }
        if (ids.size() > MAX_DELETE) {
            promise.reject("cleanup", "at most $MAX_DELETE files at a time")
            return
        }
        synchronized(this) {
            if (busy) {
                promise.reject("busy", "a deletion is already waiting")
                return
            }
            busy = true
        }
        executor.execute {
            try {
                if (Build.VERSION.SDK_INT < 30) throw Refused("unsupported", "deleting needs Android 11")
                if (prepare(server, ids, heldRoute, promise) == null) busy = false
            } catch (refused: Refused) {
                busy = false
                promise.reject(refused.code, refused.message)
            } catch (error: Exception) {
                busy = false
                // a cut connection is the server that could not be asked: nothing was deleted
                val code = if (error is java.io.IOException) "server" else "cleanup"
                promise.reject(code, error.message ?: "the clean-up failed", error)
            }
        }
    }

    /** Everything before the system's confirmation. Returns the deletion that now waits for
     * it, or null when the promise was already answered (nothing left to delete). */
    @RequiresApi(30)
    private fun prepare(server: String, ids: ReadableArray, heldRoute: String, promise: Promise): Deletion? {
        val config = config(server)
        val token = store.token(server) ?: throw Refused("setup", "this server has no backup")
        if (!SyncRules.validRoute(config.satellite, heldRoute)) throw Refused("setup", "this server can't say what it holds")
        val known = synchronized(listed) { listed[server] } ?: emptyMap()
        val asked = (0 until ids.size()).map { ids.getString(it)?.toLongOrNull() }.distinct()
        // an id the screen was never given is not deleted: it counts as changed
        val ticked = asked.mapNotNull { id -> id?.let { known[it] } }
        val unknown = asked.size - ticked.size

        val held = held(SyncClient(config, token), heldRoute, ticked.mapNotNull { it.sha256 }.distinct())
            ?: throw Refused("server", "the server could not say what it holds")
        // read after the server's answer, right before the system is asked: what changed on the
        // phone while the question travelled is not deleted either
        val current = current(server, config)
        val kept = CleanupRules.keep(ticked, current, held).let { it.copy(changed = it.changed + unknown) }
        if (kept.delete.isEmpty()) {
            promise.resolve(result(0, 0, kept, cancelled = false))
            return null
        }
        val activity = currentActivity ?: throw Refused("cleanup", "the app is not in the foreground")
        val request = MediaStore.createDeleteRequest(
            reactApplicationContext.contentResolver, kept.delete.map { Uri.parse(it.uri) })
        val deletion = Deletion(promise, server, config.excluded, kept)
        deleting = deletion
        activity.runOnUiThread {
            try {
                activity.startIntentSenderForResult(request.intentSender, DELETE_REQUEST, null, 0, 0, 0)
            } catch (error: Exception) {
                deleting = null
                busy = false
                promise.reject("cleanup", error.message ?: "the system's confirmation could not be shown", error)
            }
        }
        return deletion
    }

    /** The digests the provider holds among `digests`, or null as soon as one call is not
     * `held`'s own answer (anything but 200 with a `held` list). */
    private fun held(client: SyncClient, route: String, digests: List<String>): Set<String>? {
        val held = HashSet<String>()
        for (batch in digests.chunked(CleanupRules.HELD_BATCH)) {
            val answer = client.held(route, batch)
            val list: JSONArray = answer.body?.optJSONArray("held")?.takeIf { answer.code == 200 } ?: return null
            // only what was asked counts: an answer can't add a digest
            val asked = batch.toSet()
            for (index in 0 until list.length()) list.optString(index).takeIf { it in asked }?.let { held.add(it) }
        }
        return held
    }

    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != DELETE_REQUEST) return
        val deletion = deleting ?: return
        deleting = null
        if (resultCode != Activity.RESULT_OK) {
            busy = false
            deletion.promise.resolve(result(0, 0, deletion.kept, cancelled = true))
            return
        }
        executor.execute {
            try {
                // what is gone is what a new scan no longer finds, whatever the system answered
                val left = MediaScanner.scan(reactApplicationContext, deletion.excluded).map { it.id }.toHashSet()
                val gone = deletion.kept.delete.filter { it.id !in left }
                val bytes = gone.sumOf { it.size }
                if (gone.isNotEmpty()) {
                    store.addFreed(deletion.server, bytes, gone.size)
                    // the server keeps them; the index only stops listing what the phone no longer has
                    SyncIndex(reactApplicationContext, deletion.server).use { it.forget(gone.map { item -> item.id }) }
                    synchronized(listed) {
                        listed[deletion.server]?.let { known -> listed[deletion.server] = known - gone.map { it.id }.toSet() }
                    }
                }
                deletion.promise.resolve(result(gone.size, bytes, deletion.kept, cancelled = false))
                // what was freed reaches the summary's provider with the next report that is due
                store.config(deletion.server)?.let {
                    CleanupReport(reactApplicationContext, store, it).sendIfDue(System.currentTimeMillis())
                }
            } catch (error: Exception) {
                deletion.promise.reject("cleanup", error.message ?: "the clean-up failed", error)
            } finally {
                busy = false
            }
        }
    }

    override fun onNewIntent(intent: Intent) {}

    private fun result(deleted: Int, bytes: Long, kept: Kept, cancelled: Boolean): WritableMap =
        Arguments.createMap().apply {
            putInt("deleted", deleted)
            putDouble("bytes", bytes.toDouble())
            putInt("changed", kept.changed)
            putInt("notHeld", kept.notHeld)
            putBoolean("cancelled", cancelled)
        }

    override fun invalidate() {
        deleting?.promise?.reject("cleanup", "the app closed")
        deleting = null
        busy = false
        reactApplicationContext.removeActivityEventListener(this)
        executor.shutdownNow()
        thumbnails.shutdownNow()
    }

    private companion object {
        /** the system's confirmation for a deletion (the files module's picker is 4710) */
        const val DELETE_REQUEST = 4711
        /** the items one list holds, the largest: more would only slow the screen */
        const val MAX_LISTED = 2000
        /** the items one confirmation deletes */
        const val MAX_DELETE = 500
        const val THUMBNAILS = "cleanup"
        const val THUMBNAIL_SIZE = 256
    }
}

class CleanupPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(StarCoreCleanupModule(context))

    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
