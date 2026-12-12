package com.starcore.mobile.cleanup

import com.starcore.mobile.sync.IndexedItem
import com.starcore.mobile.sync.ItemState
import com.starcore.mobile.sync.MediaEntry
import com.starcore.mobile.sync.SyncRules
import org.json.JSONArray
import org.json.JSONObject

/** Which backed-up media the clean-up screen may list: a media.cleanup provider's rules, bounded. */
data class Rules(val kinds: Set<String>, val minBytes: Long, val keepDays: Int)

/** What may be deleted of what was ticked, and how many were dropped: `changed` since they were
 * backed up (or gone), `notHeld` by the server any more. */
data class Kept(val delete: List<IndexedItem>, val changed: Int, val notHeld: Int)

/** One kind's bytes on the phone. */
data class Totals(val backedUp: Long, val notBackedUp: Long)

/** One folder's bytes; `name` is null for the folders kept out of the backup, together. */
data class FolderTotal(val name: String?, val bytes: Long, val backedUpBytes: Long)

/** The phone's media in sizes and counts: what a report is built from. */
data class Summary(
    val video: Totals,
    val image: Totals,
    val folders: List<FolderTotal>,
    val reclaimableBytes: Long,
    val reclaimableCount: Int,
)

/**
 * The clean-up's rules that need no device: what may be listed, what may be deleted, and the
 * storage summary (client capability device.media-cleanup). The module applies them;
 * CleanupRulesTest checks them on the JVM.
 *
 * A file is deleted only when the index still calls it done under the digest it was ticked
 * with, and the media.sync provider answered `held` for that digest right before. A provider
 * of media.cleanup chooses the rules and nothing else: its answer is bounded here, and it
 * never sees an item.
 */
object CleanupRules {
    /** the least a provider's min_bytes is taken as: 1 MiB */
    const val MIN_BYTES = 1L shl 20
    const val MAX_KEEP_DAYS = 365
    /** the named folders of a report, the largest */
    const val MAX_FOLDERS = 20
    /** the digests of one `held` call */
    const val HELD_BATCH = 500
    /** a report at most once an hour, in milliseconds */
    const val REPORT_EVERY = 3_600_000L

    private const val DAY = 86_400L
    private const val NAME_LENGTH = 80
    private const val DEVICE_LENGTH = 64
    private val KINDS = setOf("video", "image")

    /** The provider's answer, bounded: videos, and photos when it lists them; any other kind
     *  is dropped. */
    fun rules(body: JSONObject?): Rules {
        val listed = body?.optJSONArray("kinds")
        val kinds = (0 until (listed?.length() ?: 0)).map { listed!!.optString(it) }.filter { it in KINDS }.toSet()
        return Rules(
            // videos are always listed; photos are added to them, never listed alone
            kinds = kinds + "video",
            minBytes = maxOf(body?.optLong("min_bytes", 0) ?: 0, MIN_BYTES),
            keepDays = (body?.optInt("keep_days", 0) ?: 0).coerceIn(0, MAX_KEEP_DAYS),
        )
    }

    /** Done, hashed, of a listed kind, large enough, and older than keepDays by
     *  `taken ?: modified`. */
    fun eligible(item: IndexedItem, rules: Rules, nowSeconds: Long): Boolean =
        item.state == ItemState.DONE && item.sha256 != null && item.kind in rules.kinds &&
            item.size >= rules.minBytes &&
            (rules.keepDays == 0 || (item.taken ?: item.modified) <= nowSeconds - rules.keepDays * DAY)

    /** The eligible items, largest first, then newest id first. */
    fun candidates(items: List<IndexedItem>, rules: Rules, nowSeconds: Long): List<IndexedItem> =
        items.filter { eligible(it, rules, nowSeconds) }
            .sortedWith(compareByDescending<IndexedItem> { it.size }.thenByDescending { it.id })

    /** The listed items the screen ticked, each once and in the order asked, and how many of
     *  `ids` are not of the list. Those are never taken: the caller counts them as changed. */
    fun ticked(ids: List<String?>, listed: Map<Long, IndexedItem>): Pair<List<IndexedItem>, Int> {
        val asked = ids.distinct()
        val found = asked.mapNotNull { id -> id?.toLongOrNull()?.takeIf { "$it" == id }?.let { listed[it] } }.distinctBy { it.id }
        return found to asked.size - found.size
    }

    /** What an answer to `held` vouches for among the digests that were `asked`, or null when
     *  it is not held's own answer - anything but 200 with a `held` list. On null nothing may
     *  be deleted. A digest that was not asked never counts. */
    fun heldOf(asked: Collection<String>, code: Int, body: JSONObject?): Set<String>? {
        if (code != 200) return null
        val list = body?.optJSONArray("held") ?: return null
        val wanted = asked.toSet()
        return (0 until list.length()).mapNotNull { index -> (list.opt(index) as? String)?.takeIf { it in wanted } }.toSet()
    }

    /** The index's done items the phone still has as they were indexed: same size, date and
     *  generation in `scanned` (a fresh scan), under the name and place they have now. An item
     *  that changed, or is gone, is not there; the index itself is left as it is. */
    fun current(indexed: List<IndexedItem>, scanned: List<MediaEntry>): Map<Long, IndexedItem> {
        val byId = scanned.associateBy { it.id }
        val current = LinkedHashMap<Long, IndexedItem>()
        for (item in indexed) {
            if (item.state != ItemState.DONE || item.sha256 == null) continue
            val entry = byId[item.id] ?: continue
            if (entry.kind != item.kind ||
                SyncRules.changed(item.size, item.modified, item.generation, entry.size, entry.modified, entry.generation)) continue
            current[item.id] = item.copy(uri = entry.uri, folder = entry.folder, bucket = entry.bucket, name = entry.name,
                taken = entry.taken)
        }
        return current
    }

    /** What may be deleted of `ticked`: still done in `current` (the index after a fresh scan)
     *  under the same sha256, and its digest in `held`. `held` null (a call failed) keeps nothing.
     *  `current` is what `current()` answers for a fresh scan. */
    fun keep(ticked: List<IndexedItem>, current: Map<Long, IndexedItem>, held: Set<String>?): Kept {
        val asked = ticked.distinctBy { it.id }
        if (held == null) return Kept(emptyList(), 0, asked.size)
        val delete = mutableListOf<IndexedItem>()
        var changed = 0
        var notHeld = 0
        for (item in asked) {
            val now = current[item.id]
            val digest = item.sha256
            when {
                now == null || digest == null || now.state != ItemState.DONE || now.sha256 != digest ||
                    now.size != item.size -> changed++
                digest !in held -> notHeld++
                else -> delete.add(now)
            }
        }
        return Kept(delete, changed, notHeld)
    }

    /** `all` is the whole phone; `done` the ids the index marks done; `excluded` bucket ids. */
    fun summary(all: List<MediaEntry>, done: Set<Long>, excluded: Set<String>, candidates: List<IndexedItem>): Summary {
        val kinds = HashMap<String, LongArray>()
        val folders = LinkedHashMap<String, LongArray>()
        val names = HashMap<String, String>()
        var kept = 0L
        for (entry in all) {
            val chosen = entry.bucketId !in excluded
            // a folder kept out of the backup is never backed up, whatever an index that is
            // behind still says
            val backedUp = chosen && entry.id in done
            kinds.getOrPut(entry.kind) { LongArray(2) }[if (backedUp) 0 else 1] += entry.size
            if (!chosen) {
                kept += entry.size
                continue
            }
            val totals = folders.getOrPut(entry.bucketId) { LongArray(2) }
            totals[0] += entry.size
            if (backedUp) totals[1] += entry.size
            names.getOrPut(entry.bucketId) { folderName(entry) }
        }
        val named = folders.entries
            .map { FolderTotal(names.getValue(it.key), it.value[0], it.value[1]) }
            .sortedWith(compareByDescending<FolderTotal> { it.bytes }.thenBy { it.name })
            .take(MAX_FOLDERS)
        fun totals(kind: String) = (kinds[kind] ?: LongArray(2)).let { Totals(it[0], it[1]) }
        return Summary(
            video = totals("video"),
            image = totals("image"),
            folders = if (kept > 0) named + FolderTotal(null, kept, 0) else named,
            reclaimableBytes = candidates.sumOf { it.size },
            reclaimableCount = candidates.size,
        )
    }

    /** A report as media.cleanup's `report` takes it: sizes, counts and the chosen folders'
     * names - never a file's name, URI or digest. */
    fun reportBody(
        device: String,
        atSeconds: Long,
        partial: Boolean,
        total: Long,
        free: Long,
        summary: Summary,
        freedBytes: Long,
        freedCount: Int,
    ): JSONObject {
        fun totals(value: Totals) = JSONObject().put("backed_up", value.backedUp).put("not_backed_up", value.notBackedUp)
        val size = maxOf(total, 0)
        return JSONObject()
            .put("device", clean(device, DEVICE_LENGTH).ifEmpty { "Android phone" })
            .put("at", atSeconds)
            .put("partial", partial)
            .put("storage", JSONObject().put("total", size).put("free", free.coerceIn(0, size)))
            .put("media", JSONObject().put("video", totals(summary.video)).put("image", totals(summary.image)))
            .put("folders", JSONArray(summary.folders.map {
                JSONObject().put("name", it.name ?: JSONObject.NULL).put("bytes", it.bytes)
                    .put("backed_up_bytes", it.backedUpBytes)
            }))
            .put("reclaimable", JSONObject().put("bytes", summary.reclaimableBytes).put("count", summary.reclaimableCount))
            .put("freed", JSONObject().put("bytes", maxOf(freedBytes, 0)).put("count", maxOf(freedCount, 0)))
    }

    /** Whether a report may go: an hour after the last one (or the clock was set back). */
    fun due(lastSent: Long, now: Long): Boolean = now - lastSent >= REPORT_EVERY || lastSent > now

    /** A folder as the phone names it: its display name, else the last part of its path. */
    private fun folderName(entry: MediaEntry): String =
        clean(entry.bucket, NAME_LENGTH)
            .ifEmpty { clean(entry.folder.trim('/').substringAfterLast('/'), NAME_LENGTH) }
            .ifEmpty { "Unnamed folder" }

    /** A name as plain text a provider accepts: by code point, without control, invisible,
     * private or unassigned characters or half a character, every kind of space a plain one,
     * trimmed, and cut to `limit` characters (never through one). */
    private fun clean(value: String, limit: Int): String {
        val kept = StringBuilder()
        var index = 0
        while (index < value.length) {
            val point = value.codePointAt(index)
            index += Character.charCount(point)
            when (Character.getType(point).toByte()) {
                Character.CONTROL, Character.FORMAT, Character.SURROGATE, Character.PRIVATE_USE,
                Character.UNASSIGNED, Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR -> Unit
                Character.SPACE_SEPARATOR -> kept.append(' ')
                else -> kept.appendCodePoint(point)
            }
        }
        val text = kept.toString().trim()
        val end = text.offsetByCodePoints(0, minOf(limit, text.codePointCount(0, text.length)))
        return text.substring(0, end).trim()
    }
}
