package com.starcore.mobile.cleanup

import com.starcore.mobile.sync.IndexedItem
import com.starcore.mobile.sync.ItemState
import com.starcore.mobile.sync.MediaEntry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CleanupRulesTest {
    private val mib = 1024L * 1024
    private val day = 86_400L
    private val now = 1_800_000_000L
    private val wide = Rules(setOf("video", "image"), 1, 0)

    private fun digest(id: Long) = "%064x".format(id)

    private fun item(
        id: Long,
        size: Long = 200 * mib,
        kind: String = "video",
        state: ItemState = ItemState.DONE,
        sha256: String? = digest(id),
        taken: Long? = now - 400 * day,
        modified: Long = now - 400 * day,
        generation: Long = 7,
    ) = IndexedItem(
        id = id, uri = "content://media/external/$kind/media/$id", kind = kind, folder = "DCIM/Camera",
        bucket = "Camera", name = "VID_$id.mp4", size = size, taken = taken, modified = modified, generation = generation,
        sha256 = sha256,
        state = state, offset = 0, attempts = 0, reason = null,
    )

    private fun entry(id: Long, kind: String, bucketId: String, bucket: String, size: Long) = MediaEntry(
        id = id, uri = "content://media/external/$kind/media/$id", kind = kind, bucketId = bucketId, bucket = bucket,
        folder = "DCIM/$bucket", name = "secret-name-$id.mp4", size = size, modified = now, generation = 1, taken = now,
    )

    @Test
    fun rulesAreBounded() {
        val least = Rules(setOf("video"), 1_048_576, 0)
        assertEquals(least, CleanupRules.rules(JSONObject("""{"kinds":["audio"],"min_bytes":0,"keep_days":-5}""")))
        assertEquals(least, CleanupRules.rules(null))
        assertEquals(least, CleanupRules.rules(JSONObject("""{"kinds":"video","min_bytes":"a lot","keep_days":null}""")))
        assertEquals(365, CleanupRules.rules(JSONObject("""{"keep_days":9999}""")).keepDays)
        assertEquals(
            Rules(setOf("video", "image"), 104_857_600, 30),
            CleanupRules.rules(JSONObject("""{"kinds":["video","image"],"min_bytes":104857600,"keep_days":30}""")),
        )
        assertEquals(1_048_576L, CleanupRules.MIN_BYTES)
        // videos are always listed: photos are added to them, never listed alone
        assertEquals(setOf("video", "image"), CleanupRules.rules(JSONObject("""{"kinds":["image"]}""")).kinds)
        assertEquals(setOf("video", "image"), CleanupRules.rules(JSONObject("""{"kinds":["image","audio","video"]}""")).kinds)
    }

    @Test
    fun onlyHeldsOwnAnswerCountsAndOnlyForWhatWasAsked() {
        val a = digest(1); val b = digest(2); val c = digest(3)
        fun body(text: String) = JSONObject(text)
        assertEquals(setOf(a), CleanupRules.heldOf(listOf(a, b), 200, body("""{"held":["$a","$c",7,"$a",null]}""")))
        assertEquals(emptySet<String>(), CleanupRules.heldOf(listOf(a, b), 200, body("""{"held":[]}""")))
        // anything else is no answer at all: nothing may be deleted on it
        assertEquals(null, CleanupRules.heldOf(listOf(a), 200, null))
        assertEquals(null, CleanupRules.heldOf(listOf(a), 200, body("""{"known":["$a"]}""")))
        assertEquals(null, CleanupRules.heldOf(listOf(a), 200, body("""{"held":"$a"}""")))
        assertEquals(null, CleanupRules.heldOf(listOf(a), 200, body("""{"held":{"0":"$a"}}""")))
        for (code in listOf(201, 204, 302, 400, 401, 403, 404, 500, 503)) {
            assertEquals("$code", null, CleanupRules.heldOf(listOf(a), code, body("""{"held":["$a"]}""")))
        }
    }

    @Test
    fun onlyWhatWasListedIsTicked() {
        val a = item(1); val b = item(2)
        val listed = mapOf(1L to a, 2L to b)
        // each listed id once, in the order asked; what is not of the list is counted, never taken
        assertEquals(listOf(b, a) to 4, CleanupRules.ticked(listOf("2", "1", "2", "99", "x", null, " 1", "1"), listed))
        assertEquals(emptyList<IndexedItem>() to 1, CleanupRules.ticked(listOf("1"), emptyMap()))
        assertEquals(emptyList<IndexedItem>() to 0, CleanupRules.ticked(emptyList(), listed))
    }

    @Test
    fun onlyDoneHashedLargeOldItemsOfAListedKindAreEligible() {
        val rules = Rules(setOf("video"), 100 * mib, 30)
        assertTrue(CleanupRules.eligible(item(1), rules, now))
        assertFalse(CleanupRules.eligible(item(2, state = ItemState.PENDING), rules, now))
        assertFalse(CleanupRules.eligible(item(3, state = ItemState.UPLOADING), rules, now))
        assertFalse(CleanupRules.eligible(item(4, state = ItemState.FAILED), rules, now))
        assertFalse(CleanupRules.eligible(item(5, sha256 = null), rules, now))
        assertFalse(CleanupRules.eligible(item(6, kind = "image"), rules, now))
        assertFalse(CleanupRules.eligible(item(7, size = 100 * mib - 1), rules, now))
        assertTrue(CleanupRules.eligible(item(8, size = 100 * mib), rules, now))
        assertFalse(CleanupRules.eligible(item(9, taken = now - 29 * day), rules, now))
        assertTrue(CleanupRules.eligible(item(10, taken = now - 30 * day), rules, now))
        // without a date of its own, the file's
        assertFalse(CleanupRules.eligible(item(11, taken = null, modified = now - 29 * day), rules, now))
        assertTrue(CleanupRules.eligible(item(12, taken = null, modified = now - 31 * day), rules, now))
        // no days to keep: its date is not asked
        assertTrue(CleanupRules.eligible(item(13, taken = now + day), rules.copy(keepDays = 0), now))
    }

    @Test
    fun candidatesAreLargestFirst() {
        val items = listOf(item(1, size = 5), item(2, size = 9), item(3, size = 7), item(4, size = 9),
            item(5, size = 8, state = ItemState.PENDING))
        assertEquals(listOf(4L, 2L, 3L, 1L), CleanupRules.candidates(items, wide, now).map { it.id })
    }

    @Test
    fun onlyWhatIsUnchangedSinceItWasIndexedIsCurrent() {
        fun scanned(item: IndexedItem, size: Long = item.size, modified: Long = item.modified,
                    generation: Long = item.generation, name: String = item.name) = MediaEntry(
            id = item.id, uri = item.uri, kind = item.kind, bucketId = "b1", bucket = item.bucket, folder = item.folder,
            name = name, size = size, modified = modified, generation = generation, taken = item.taken,
        )
        val same = item(1); val resized = item(2); val touched = item(3); val rewritten = item(4); val gone = item(5)
        val renamed = item(6); val pending = item(7, state = ItemState.PENDING); val unhashed = item(8, sha256 = null)
        val current = CleanupRules.current(
            listOf(same, resized, touched, rewritten, gone, renamed, pending, unhashed),
            listOf(scanned(same), scanned(resized, size = resized.size - 1), scanned(touched, modified = touched.modified + 1),
                scanned(rewritten, generation = 8), scanned(renamed, name = "Holiday.mp4"), scanned(pending), scanned(unhashed),
                entry(99, "video", "b1", "Camera", 5)),
        )
        assertEquals(setOf(1L, 6L), current.keys)
        assertEquals(same, current[1])
        // a new name is the same file: it is listed under the name it has now
        assertEquals(renamed.copy(name = "Holiday.mp4"), current[6])
    }

    @Test
    fun aChangedOrGoneItemIsNeverKept() {
        val a = item(1); val b = item(2); val c = item(3); val d = item(4); val e = item(5)
        val current = mapOf(
            1L to a,
            2L to b.copy(sha256 = digest(99)),
            4L to d.copy(state = ItemState.PENDING, sha256 = null),
            5L to e.copy(size = e.size + 1),
        )
        val held = setOf(a, b, c, d, e).mapNotNull { it.sha256 }.toSet() + digest(99)
        assertEquals(Kept(listOf(a), changed = 4, notHeld = 0), CleanupRules.keep(listOf(a, b, c, d, e), current, held))
    }

    @Test
    fun anItemTheServerDoesNotHoldIsNeverKept() {
        val a = item(1); val b = item(2)
        val current = mapOf(1L to a, 2L to b)
        assertEquals(Kept(listOf(a), 0, 1), CleanupRules.keep(listOf(a, b), current, setOf(digest(1))))
        assertEquals(Kept(emptyList(), 0, 2), CleanupRules.keep(listOf(a, b), current, emptySet()))
        // ticked twice, deleted once
        assertEquals(Kept(listOf(a), 0, 0), CleanupRules.keep(listOf(a, a), current, setOf(digest(1))))
    }

    @Test
    fun aFailedHeldCallKeepsNothing() {
        val ticked = listOf(item(1), item(2), item(3))
        assertEquals(Kept(emptyList(), 0, 3), CleanupRules.keep(ticked, ticked.associateBy { it.id }, null))
    }

    @Test
    fun theSummarySplitsByKindAndNamesOnlyChosenFolders() {
        val all = listOf(
            entry(1, "video", "b1", "Camera", 10), entry(2, "video", "b1", "Camera", 10),
            entry(3, "image", "b1", "Camera", 3), entry(4, "video", "b2", "Private", 7),
        )
        val summary = CleanupRules.summary(all, done = setOf(1L, 2L), excluded = setOf("b2"),
            candidates = listOf(item(1, size = 10), item(2, size = 10)))
        assertEquals(Totals(20, 7), summary.video)
        assertEquals(Totals(0, 3), summary.image)
        assertEquals(listOf(FolderTotal("Camera", 23, 20), FolderTotal(null, 7, 0)), summary.folders)
        assertEquals(20L, summary.reclaimableBytes)
        assertEquals(2, summary.reclaimableCount)
        // an id the index calls done in a folder kept out is not backed up: the index is behind
        val behind = CleanupRules.summary(all, done = setOf(4L), excluded = setOf("b2"), candidates = emptyList())
        assertEquals(Totals(0, 27), behind.video)
    }

    @Test
    fun atMostTwentyNamedFolders() {
        val all = (1L..25L).map { entry(it, "video", "b$it", "Folder $it", it * 100) }
        val folders = CleanupRules.summary(all, emptySet(), emptySet(), emptyList()).folders
        assertEquals(20, folders.size)
        assertEquals((25L downTo 6L).map { "Folder $it" }, folders.map { it.name })
    }

    @Test
    fun aFoldersNameIsCutAndCleaned() {
        val all = listOf(entry(1, "video", "b1", "x".repeat(200), 5), entry(2, "video", "b2", "A\u0000B\nC", 4),
            entry(3, "video", "b3", "", 3))
        val names = CleanupRules.summary(all, emptySet(), emptySet(), emptyList()).folders.map { it.name }
        assertEquals(listOf("x".repeat(80), "ABC", "DCIM"), names)
    }

    @Test
    fun aNameHoldsNothingAProviderWouldRefuse() {
        // what is invisible or not a plain space goes, by code point: a provider that takes
        // printable characters only would otherwise refuse the whole summary, every time
        val all = listOf(
            entry(1, "video", "b1", "Fam\u200Dily \uD83C\uDFD6", 9),   // a joiner, then an emoji that stays
            entry(2, "video", "b2", "A\u00A0B\u2003C", 8),              // other spaces become plain ones
            entry(3, "video", "b3", "\u202ECamera\u200B", 7),           // direction and zero-width marks
            entry(4, "video", "b4", "x".repeat(79) + "\uD83C\uDFD6\uD83C\uDFD6", 6),   // cut between characters
            entry(5, "video", "b5", "\uD83C", 5),                        // half a character alone: no name left
        )
        val names = CleanupRules.summary(all, emptySet(), emptySet(), emptyList()).folders.map { it.name }
        assertEquals(listOf("Family \uD83C\uDFD6", "A B C", "Camera", "x".repeat(79) + "\uD83C\uDFD6", "Unnamed folder"), names)
        val device = CleanupRules.reportBody("Pho\u200Bne\u00A0X\u0007", now, false, 1, 1,
            CleanupRules.summary(emptyList(), emptySet(), emptySet(), emptyList()), 0, 0).getString("device")
        assertEquals("Phone X", device)
    }

    @Test
    fun theReportHoldsNoNameUriOrDigest() {
        val all = listOf(entry(1, "video", "b1", "Camera", 10), entry(2, "image", "b2", "Private", 7))
        val candidates = listOf(item(1, size = 10))
        val summary = CleanupRules.summary(all, setOf(1L), setOf("b2"), candidates)
        val body = CleanupRules.reportBody("Phone", now, true, 1000, 400, summary, 12, 3)
        val text = body.toString()
        for (hidden in all.flatMap { listOf(it.name, it.uri) } + candidates.flatMap { listOf(it.name, it.uri, it.sha256!!) } + "Private") {
            assertFalse(hidden, text.contains(hidden))
        }
        assertEquals(setOf("device", "at", "partial", "storage", "media", "folders", "reclaimable", "freed"),
            body.keys().asSequence().toSet())
        assertEquals("Phone", body.getString("device"))
        assertEquals(now, body.getLong("at"))
        assertTrue(body.getBoolean("partial"))
        assertEquals("""{"total":1000,"free":400}""", ordered(body.getJSONObject("storage"), "total", "free"))
        assertEquals(setOf("video", "image"), body.getJSONObject("media").keys().asSequence().toSet())
        assertEquals("""{"backed_up":10,"not_backed_up":0}""",
            ordered(body.getJSONObject("media").getJSONObject("video"), "backed_up", "not_backed_up"))
        assertEquals("""{"backed_up":0,"not_backed_up":7}""",
            ordered(body.getJSONObject("media").getJSONObject("image"), "backed_up", "not_backed_up"))
        val folders = body.getJSONArray("folders")
        assertEquals(2, folders.length())
        assertEquals("""{"name":"Camera","bytes":10,"backed_up_bytes":10}""",
            ordered(folders.getJSONObject(0), "name", "bytes", "backed_up_bytes"))
        assertTrue(folders.getJSONObject(1).isNull("name"))
        assertTrue(folders.getJSONObject(1).has("name"))
        assertEquals("""{"bytes":10,"count":1}""", ordered(body.getJSONObject("reclaimable"), "bytes", "count"))
        assertEquals("""{"bytes":12,"count":3}""", ordered(body.getJSONObject("freed"), "bytes", "count"))
        // what a provider would refuse is never sent: more free than there is, a long or empty name
        val odd = CleanupRules.reportBody(" ".repeat(3) + "n".repeat(100), now, false, 100, 900, summary, 0, 0)
        assertEquals(100L, odd.getJSONObject("storage").getLong("free"))
        assertEquals("n".repeat(64), odd.getString("device"))
        assertEquals("Android phone", CleanupRules.reportBody("", now, false, 1, 1, summary, 0, 0).getString("device"))
    }

    @Test
    fun aReportIsDueOnceAnHour() {
        val millis = now * 1000
        assertTrue(CleanupRules.due(0, millis))
        assertFalse(CleanupRules.due(millis - 3_599_999, millis))
        assertTrue(CleanupRules.due(millis - 3_600_000, millis))
        // a clock set back does not silence it
        assertTrue(CleanupRules.due(millis + 1, millis))
    }

    /** The object's keys, which must be exactly `keys`, in that order. */
    private fun ordered(json: JSONObject, vararg keys: String): String {
        assertEquals(keys.toSet(), json.keys().asSequence().toSet())
        return keys.joinToString(",", "{", "}") { key ->
            val value = json.get(key)
            "\"$key\":" + if (value is String) "\"$value\"" else "$value"
        }
    }
}
