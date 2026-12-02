package com.starcore.mobile.widgets

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WidgetLayoutTest {
    private val rows = listOf(
        Row.Status("Healthy", "ok", null),
        Row.Metric("CPU", "23%", 0.23f, "neutral"),
        Row.Metric("RAM", "41%", 0.41f, "warn"),
        Row.Field("Uptime", "1h 2m"),
        Row.Item("Disk almost full", "warn"),
    )

    @Test
    fun aSmallWidgetKeepsTheFirstRowsThatFit() {
        assertEquals(rows.take(1), WidgetLayout.fit(rows, heightDp = 70))
        assertEquals(rows.take(3), WidgetLayout.fit(rows, heightDp = 160))
        assertEquals(rows, WidgetLayout.fit(rows, heightDp = 400))
    }

    @Test
    fun largerTextLeavesRoomForFewerRows() {
        assertEquals(rows.take(2), WidgetLayout.fit(rows, heightDp = 160, textScale = 1.5f))
    }

    @Test
    fun smallerTextNeverFitsMoreRowsThanTheirLayoutsAllow() {
        assertEquals(WidgetLayout.fit(rows, heightDp = 160), WidgetLayout.fit(rows, heightDp = 160, textScale = 0.85f))
    }

    @Test
    fun evenTheSmallestWidgetShowsOneRow() {
        assertEquals(rows.take(1), WidgetLayout.fit(rows, heightDp = 10))
    }

    @Test
    fun segmentsLitFollowTheFraction() {
        assertEquals(0, WidgetLayout.segments(0f))
        assertEquals(3, WidgetLayout.segments(0.23f))
        assertEquals(6, WidgetLayout.segments(0.5f))
        assertEquals(12, WidgetLayout.segments(1f))
        assertEquals(1, WidgetLayout.segments(0.01f))
    }

    @Test
    fun aMetricBarCarriesSeverityNotTheAccent() {
        assertEquals(WidgetLayout.INK, WidgetLayout.barColor("neutral"))
        assertEquals(WidgetLayout.INK, WidgetLayout.barColor("ok"))
        assertEquals(WidgetLayout.WARN, WidgetLayout.barColor("warn"))
        assertEquals(WidgetLayout.DANGER, WidgetLayout.barColor("danger"))
    }

    @Test
    fun stateDotsKeepTheirMeaningInBlackAndWhite() {
        assertEquals(WidgetLayout.OK, WidgetLayout.dotColor("ok", mono = false))
        assertEquals(WidgetLayout.INK, WidgetLayout.dotColor("ok", mono = true))
        assertEquals(WidgetLayout.WARN, WidgetLayout.dotColor("warn", mono = true))
        assertEquals(WidgetLayout.DANGER, WidgetLayout.dotColor("danger", mono = true))
        assertEquals(WidgetLayout.MUTED, WidgetLayout.dotColor(null, mono = false))
    }

    @Test
    fun theHeaderDotIsTheAccentOrWhite() {
        assertEquals(0xFF5B95F7.toInt(), WidgetLayout.accentColor(0xFF5B95F7.toInt(), mono = false))
        assertEquals(WidgetLayout.INK, WidgetLayout.accentColor(0xFF5B95F7.toInt(), mono = true))
    }

    @Test
    fun eachStateHasItsMessage() {
        assertEquals("Waiting for StarCore", WidgetLayout.message(ViewState.Waiting))
        assertEquals("Open StarCore to sign in again", WidgetLayout.message(ViewState.SignedOut))
        assertEquals("Not available - tap to choose again", WidgetLayout.message(ViewState.Unavailable))
        assertNull(WidgetLayout.message(ViewState.Ready(RenderModel("x", null, null, emptyList()), stale = false, at = 0)))
    }

    @Test
    fun aStaleWidgetSaysHowOldItIs() {
        val ready = ViewState.Ready(RenderModel("x", null, null, emptyList()), stale = true, at = 1_000_000L)
        assertEquals("not up to date · 5 min ago", WidgetLayout.staleLabel(ready, nowMillis = 1_000_000L + 300_000L))
        assertNull(WidgetLayout.staleLabel(ready.copy(stale = false), nowMillis = 1_000_000L))
    }

    @Test
    fun aFullServerSaysSo() {
        assertEquals("StarCore allows no more devices", WidgetLayout.message(ViewState.Full))
    }
}
