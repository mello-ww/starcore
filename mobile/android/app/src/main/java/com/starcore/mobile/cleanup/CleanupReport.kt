package com.starcore.mobile.cleanup

import android.content.Context
import android.os.Environment
import android.os.StatFs
import com.starcore.mobile.sync.MediaAccess
import com.starcore.mobile.sync.MediaScanner
import com.starcore.mobile.sync.SyncClient
import com.starcore.mobile.sync.SyncConfig
import com.starcore.mobile.sync.SyncIndex
import com.starcore.mobile.sync.SyncStore

/**
 * The phone's storage summary for a media.cleanup provider, sent when the person turned it on:
 * sizes, counts and the names of the folders chosen for the backup - never a file's name, URI
 * or digest (CleanupRules.reportBody). It goes with a device credential limited to that
 * capability, to the backup's own origin, at most once an hour. What the person freed is kept
 * until a report goes through; any other failure is dropped, and the next one is built anew.
 */
class CleanupReport(private val context: Context, private val store: SyncStore, private val config: SyncConfig) {
    /** Sends a summary when one is due. True when it went through; never throws. */
    fun sendIfDue(now: Long): Boolean =
        try {
            send(now)
        } catch (_: Exception) {
            false
        }

    private fun send(now: Long): Boolean {
        val server = config.server
        val cleanup = store.cleanup(server) ?: return false
        if (!CleanupRules.due(store.cleanupSentAt(server), now)) return false
        val token = store.cleanupToken(server) ?: return false
        val access = MediaScanner.access(context)
        if (access == MediaAccess.NONE) return false

        val client = SyncClient(config.copy(satellite = cleanup.satellite), token)
        val answer = client.rules(cleanup.rulesRoute)
        if (answer.code != 200 || answer.body == null) return false
        val rules = CleanupRules.rules(answer.body)

        // the whole phone, in sizes: the folders kept out of the backup count, unnamed
        val all = MediaScanner.scan(context, emptySet())
        val indexed = SyncIndex(context, server).use { it.backedUp() }
        val current = CleanupRules.current(indexed, all.filter { it.bucketId !in config.excluded })
        val candidates = CleanupRules.candidates(current.values.toList(), rules, now / 1000)
        val summary = CleanupRules.summary(all, current.keys, config.excluded, candidates)

        val disk = StatFs(Environment.getDataDirectory().path)
        val (freedBytes, freedCount) = store.freed(server)
        val body = CleanupRules.reportBody(
            config.device, now / 1000, access == MediaAccess.PARTIAL, disk.totalBytes, disk.availableBytes,
            summary, freedBytes, freedCount,
        )
        if (client.report(cleanup.reportRoute, body).code != 200) return false
        store.saveCleanupSentAt(server, now)
        store.takeFreed(server, freedBytes, freedCount)
        return true
    }
}
