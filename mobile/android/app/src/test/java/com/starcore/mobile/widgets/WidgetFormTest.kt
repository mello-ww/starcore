package com.starcore.mobile.widgets

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetFormTest {
    private val healthy = Row.Status("Server healthy", "ok", null)
    private val cpu = Row.Metric("CPU", "12%", 0.12f, "neutral")
    private val ram = Row.Metric("RAM", "41%", 0.41f, "warn")
    private val satellites = Row.Metric("Satellites", "6/6", null, "neutral")
    private val reset = Row.Field("Reset", "02:14")
    private val warnings = Row.Item("Disk almost full", "warn")

    private fun model(vararg rows: Row, layout: String = "card", icon: String? = null) =
        RenderModel("Status", icon, null, rows.toList(), layout)

    private val fiveCells = 5 * 85
    private val threeCells = 3 * 85

    @Test
    fun cellsFollowTheFiveColumnGrid() {
        assertEquals(5, WidgetLayout.cells(425))
        assertEquals(2, WidgetLayout.cells(180))
        assertEquals(1, WidgetLayout.cells(40))
    }

    @Test
    fun aStatusBlockMakesALargeHeader() {
        val form = WidgetForm.plan(model(healthy, cpu), "card", fiveCells) as Form.Card
        assertEquals(Header("Server healthy", "ok", large = true, value = null), form.header)
    }

    @Test
    fun withoutStatusTheTitleIsTheHeaderAndANarrowCardShowsTheFirstValue() {
        val narrow = WidgetForm.plan(model(cpu, ram), "card", threeCells) as Form.Card
        assertEquals(Header("Status", null, large = false, value = "12%"), narrow.header)
        val wide = WidgetForm.plan(model(cpu, ram), "card", fiveCells) as Form.Card
        assertEquals(Header("Status", null, large = false, value = null), wide.header)
    }

    @Test
    fun twoOrThreeMetricsSitInColumnsFourCellsWideOrMore() {
        val wide = WidgetForm.plan(model(healthy, cpu, ram, satellites), "card", fiveCells) as Form.Card
        assertEquals(listOf(Part.Columns(listOf(cpu, ram, satellites))), wide.parts)
        val narrow = WidgetForm.plan(model(healthy, cpu, ram, satellites), "card", threeCells) as Form.Card
        assertEquals(listOf(Part.MetricLine(cpu, null), Part.MetricLine(ram, null), Part.MetricLine(satellites, null)), narrow.parts)
    }

    @Test
    fun aSingleMetricIsALineEvenWide() {
        val form = WidgetForm.plan(model(healthy, cpu), "card", fiveCells) as Form.Card
        assertEquals(listOf(Part.MetricLine(cpu, null)), form.parts)
    }

    @Test
    fun moreThanThreeMetricsInARowAreSplitIntoColumnsOfThree() {
        val disk = Row.Metric("Disk", "70%", 0.7f, "neutral")
        val form = WidgetForm.plan(model(cpu, ram, satellites, disk), "card", fiveCells) as Form.Card
        assertEquals(listOf(Part.Columns(listOf(cpu, ram, satellites)), Part.MetricLine(disk, null)), form.parts)
    }

    @Test
    fun aFieldAfterAMetricSitsBesideItsLine() {
        val form = WidgetForm.plan(model(cpu, reset, ram), "card", threeCells) as Form.Card
        assertEquals(listOf(Part.MetricLine(cpu, "02:14"), Part.MetricLine(ram, null)), form.parts)
    }

    @Test
    fun aListIsALineOfChips() {
        val other = Row.Item("Backup late", null)
        val form = WidgetForm.plan(model(healthy, warnings, other), "card", fiveCells) as Form.Card
        assertEquals(listOf(Part.Chips(listOf(warnings, other))), form.parts)
    }

    @Test
    fun fieldsTextsAndDotsKeepTheirOrder() {
        val dots = Row.Dots(listOf(0f, 1f), 7)
        val form = WidgetForm.plan(model(Row.Field("Streak", "12 d"), dots, Row.Text("note")), "card", fiveCells) as Form.Card
        assertEquals(listOf(Part.FieldLine(Row.Field("Streak", "12 d")), Part.Dots(listOf(0f, 1f), 7), Part.TextLine("note")), form.parts)
    }

    @Test
    fun roundWithAMaxDrawsARing() {
        val session = Row.Metric("Claude", "42%", 0.42f, "neutral")
        val form = WidgetForm.plan(model(session, Row.Field("Week", "68%"), layout = "round"), "round", 170)
        assertEquals(Form.Round(label = "Claude", value = "42%", fraction = 0.42f, tone = "neutral", under = "Week 68%", icon = null), form)
    }

    @Test
    fun roundWithoutAMaxIsADisc() {
        val form = WidgetForm.plan(model(Row.Field("Metz", "3°"), layout = "round", icon = "sun"), "round", 170)
        assertEquals(Form.Round(label = "Metz", value = "3°", fraction = null, tone = "neutral", under = null, icon = "sun"), form)
    }

    @Test
    fun roundWithoutAnyValueFallsBackToACard() {
        assertTrue(WidgetForm.plan(model(warnings, layout = "round"), "round", 170) is Form.Card)
    }

    @Test
    fun aPillTakesTheFirstValueAndTheNextFieldAtItsEnd() {
        val form = WidgetForm.plan(model(Row.Field("Away", "2h14"), Row.Field("Streak", "4 d"), layout = "pill"), "pill", 170)
        assertEquals(Form.Pill(dotTone = null, icon = null, label = "Away", value = "2h14", end = "4 d", fraction = null, tone = "neutral"), form)
    }

    @Test
    fun aMetricWithAMaxGivesThePillABar() {
        val form = WidgetForm.plan(model(Row.Metric("Claude", "42%", 0.42f, "warn"), layout = "pill"), "pill", 200) as Form.Pill
        assertEquals(0.42f, form.fraction)
        assertEquals("warn", form.tone)
        assertNull(form.end)
    }

    @Test
    fun aStatusPillKeepsItsDot() {
        val form = WidgetForm.plan(model(healthy, layout = "pill"), "pill", 200) as Form.Pill
        assertEquals("ok", form.dotTone)
        assertEquals("Server healthy", form.value)
    }

    @Test
    fun dotsLevelsAreClampedAndUnreadableValuesAreUnlit() {
        assertEquals(listOf(0f, 0.5f, 1f, -1f, -1f, 1f), WidgetForm.levels(JSONArray("""[0, 2, 4, "x", -1, 9]"""), 4))
        val many = JSONArray((0 until 400).toList())
        val levels = WidgetForm.levels(many, 399)
        assertEquals(371, levels.size)
        assertEquals(1f, levels.last())
        assertEquals(emptyList<Float>(), WidgetForm.levels("not a list", 4))
        assertEquals(listOf(0f, 1f), WidgetForm.levels(JSONArray("[1, 3]").let { JSONArray("[0, 3]") }, null))
    }

    @Test
    fun aDotsBlockBecomesADotsRow() {
        val document = JSONObject(
            """{"widgets": [{"id": "c", "blocks": [{"type": "dots", "values": "${'$'}.days", "max": 4, "rows": 5}]}]}""",
        )
        val decl = WidgetModel.parseWidgets("Sat", document)[0]
        val rows = WidgetModel.bind(decl, JSONObject("""{"days": [0, 4]}""")).rows
        assertEquals(listOf(Row.Dots(listOf(0f, 1f), 5)), rows)
    }

    @Test
    fun anUnknownLayoutIsACard() {
        assertTrue(WidgetForm.plan(model(healthy), "hexagon", fiveCells) is Form.Card)
    }
}
