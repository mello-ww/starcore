package com.starcore.mobile.files

import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * The words of the transfers notification (TransferNotices), apart from Android so they can be
 * tested on the JVM. A size reads as the app's own lines do (the contract's `bytes` format: base
 * 1024, one decimal, whole bytes), so the notification and the transfers screen agree.
 */
object TransferText {
    private val UNITS = listOf("B", "KB", "MB", "GB", "TB")

    /** One transfer that ended: `error` is null when it was done. */
    data class Finished(val name: String, val upload: Boolean, val error: String?)

    /** What the notification becomes once the last transfer ended. */
    data class Result(val title: String, val text: String?, val failed: Boolean, val upload: Boolean)

    fun bytes(value: Long): String {
        var amount = value.toDouble()
        var index = 0
        while (abs(amount) >= 1024 && index < UNITS.size - 1) {
            amount /= 1024
            index += 1
        }
        if (index == 0) return "${amount.roundToLong()} ${UNITS[0]}"
        val tenths = (amount * 10).roundToLong()
        val shown = if (tenths % 10 == 0L) (tenths / 10).toString() else "${tenths / 10}.${abs(tenths % 10)}"
        return "$shown ${UNITS[index]}"
    }

    fun percent(received: Long, total: Long): Int =
        if (total <= 0) 0 else minOf(100L, (received * 100.0 / total).roundToLong()).toInt().coerceAtLeast(0)

    fun ongoingTitle(name: String, upload: Boolean): String = if (upload) "Uploading $name" else "Downloading $name"

    /** "512 KB of 2 MB · 25%", what was received while the total isn't known, else nothing. */
    fun progressText(received: Long, total: Long): String = when {
        total > 0 -> "${bytes(received)} of ${bytes(total)} · ${percent(received, total)}%"
        received > 0 -> bytes(received)
        else -> ""
    }

    /** Whether an update is due: the first one always, then one per `interval`. */
    fun due(last: Long, now: Long, interval: Long): Boolean = last <= 0L || now - last >= interval

    /** One line for every transfer that ended since the notification appeared; null when none
     * did (every one was cancelled), and the notification goes. */
    fun result(finished: List<Finished>): Result? {
        if (finished.isEmpty()) return null
        val upload = finished.all { it.upload }
        if (finished.size == 1) {
            val one = finished[0]
            return if (one.error == null) {
                Result(if (one.upload) "Uploaded ${one.name}" else "Downloaded ${one.name}", null, false, one.upload)
            } else {
                Result(if (one.upload) "Couldn't upload ${one.name}" else "Couldn't download ${one.name}", one.error, true, one.upload)
            }
        }
        val verb = when {
            upload -> "upload"
            finished.none { it.upload } -> "download"
            else -> "transfer"
        }
        val failed = finished.filter { it.error != null }
        if (failed.isEmpty()) {
            val done = when (verb) {
                "upload" -> "Uploaded"
                "download" -> "Downloaded"
                else -> "Transferred"
            }
            return Result("$done ${finished.size} files", null, false, upload)
        }
        return Result("Couldn't $verb ${failed.size} of ${finished.size} files", failed.joinToString(", ") { it.name }, true, upload)
    }
}
