package com.starcore.mobile.widgets

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Locale
import kotlin.math.abs
import kotlin.math.floor

/**
 * Display text of a value, exactly as the other clients and the Engine write it ("Formats" in
 * docs/reference/ui-contract.md; checked against contracts/ui/fixtures/formats.json).
 */
object WidgetFormat {
    private const val DASH = "—"
    private val MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
    private val BYTES = listOf("B", "KB", "MB", "GB", "TB")
    private val BITS = listOf("b/s", "kb/s", "Mb/s", "Gb/s", "Tb/s")

    fun format(value: Any?, format: String? = null, unit: String? = null, nowSeconds: Double? = null, utc: Boolean = false): String {
        val plain = if (value == JSONObject.NULL) null else value
        if (plain == null || plain is JSONObject || plain is JSONArray || plain is Map<*, *> || plain is Collection<*>) return DASH
        val number = (plain as? Number)?.toDouble()?.takeIf { it.isFinite() }
        val text = when {
            plain is Boolean -> if (plain) "Yes" else "No"
            number == null -> plain.toString()
            format == "integer" -> trim(number, 0)
            format == "percent" -> return "${trim(number, 1)}%"
            format == "bytes" -> return scaled(number, BYTES, 1024.0)
            format == "byterate" -> return "${scaled(number, BYTES, 1024.0)}/s"
            format == "bitrate" -> return scaled(maxOf(number, 0.0) * 8, BITS, 1000.0)
            format == "duration" -> return duration(number)
            format == "time" || format == "date" || format == "datetime" -> return moment(number, format, utc)
            format == "relative" -> return relative(number, nowSeconds ?: System.currentTimeMillis() / 1000.0)
            else -> trim(number, 2)
        }
        return if (unit.isNullOrEmpty()) text else "$text $unit"
    }

    /** Whether a `visible` value shows its block: null, false, 0, "" and [] hide it. */
    fun visible(value: Any?): Boolean = when (value) {
        null, JSONObject.NULL -> false
        is Boolean -> value
        is Number -> value.toDouble() != 0.0
        is String -> value.isNotEmpty()
        is JSONArray -> value.length() > 0
        is JSONObject -> value.length() > 0
        is Collection<*> -> value.isNotEmpty()
        else -> true
    }

    // halves round away from zero, as JavaScript's toFixed does for the values formats see
    private fun roundHalfUp(value: Double, digits: Int): Double {
        var factor = 1.0
        repeat(digits) { factor *= 10 }
        val rounded = floor(abs(value) * factor + 0.5) / factor
        return if (value >= 0) rounded else -rounded
    }

    private fun trim(value: Double, digits: Int): String {
        val rounded = roundHalfUp(value, digits)
        val text = if (digits > 0) {
            String.format(Locale.ROOT, "%.${digits}f", rounded).trimEnd('0').trimEnd('.')
        } else {
            rounded.toLong().toString()
        }
        return if (text == "-0" || text.isEmpty()) "0" else text
    }

    private fun scaled(value: Double, units: List<String>, base: Double): String {
        var index = 0
        var amount = value
        while (abs(amount) >= base && index < units.size - 1) {
            amount /= base
            index++
        }
        return "${if (index == 0) trim(amount, 0) else trim(amount, 1)} ${units[index]}"
    }

    private fun duration(seconds: Double): String {
        val total = roundHalfUp(seconds, 0).toLong()
        val parts = listOf(86400L to "d", 3600L to "h", 60L to "m", 1L to "s")
        for ((index, part) in parts.withIndex()) {
            val (size, unit) = part
            if (total >= size || size == 1L) {
                val whole = total / size
                val rest = if (index < parts.size - 1) (total % size) / parts[index + 1].first else 0
                return if (rest != 0L) "$whole$unit $rest${parts[index + 1].second}" else "$whole$unit"
            }
        }
        return "${total}s"
    }

    private fun moment(seconds: Double, format: String, utc: Boolean): String {
        val zone: ZoneId = if (utc) ZoneOffset.UTC else ZoneId.systemDefault()
        val time = Instant.ofEpochSecond(floor(seconds).toLong()).atZone(zone)
        val clock = String.format(Locale.ROOT, "%02d:%02d", time.hour, time.minute)
        val day = "${time.dayOfMonth} ${MONTHS[time.monthValue - 1]} ${time.year}"
        return when (format) {
            "time" -> clock
            "date" -> day
            else -> "$day, $clock"
        }
    }

    private fun relative(seconds: Double, now: Double): String {
        val difference = now - seconds
        val size = abs(difference)
        if (size < 10) return "just now"
        val amount = when {
            size < 60 -> "${size.toLong()}s"
            size < 3600 -> "${(size / 60).toLong()} min"
            size < 86400 -> "${(size / 3600).toLong()} h"
            else -> "${(size / 86400).toLong()} d"
        }
        return if (difference > 0) "$amount ago" else "in $amount"
    }
}
