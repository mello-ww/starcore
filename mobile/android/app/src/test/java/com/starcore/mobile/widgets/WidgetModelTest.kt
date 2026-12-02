package com.starcore.mobile.widgets

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetModelTest {
    // a widget declared the way a monitoring Satellite declares its Home summary (contract 1.1)
    private val document = JSONObject(
        """
        {"widgets": [{
          "id": "health", "title": "Health", "icon": "activity",
          "action": {"navigate": "overview"},
          "blocks": [
            {"type": "status", "label": "${'$'}.health_label", "tone": "${'$'}.health_tone", "detail": "${'$'}.health_detail"},
            {"type": "metric", "label": "CPU", "value": "${'$'}.cpu_percent", "format": "percent", "max": 100, "tone": "${'$'}.cpu_tone"},
            {"type": "metric", "label": "Satellites", "value": "${'$'}.satellites"},
            {"type": "list", "visible": "${'$'}.warning_items", "items": "${'$'}.warning_items", "item": {"title": "${'$'}.title", "tone": "${'$'}.tone"}},
            {"type": "chart", "series": []},
            {"type": "field", "label": "Uptime", "value": "${'$'}.uptime", "format": "duration"},
            {"type": "text", "text": "${'$'}${'$'}literal"}
          ]
        }]}
        """.trimIndent(),
    )

    @Test
    fun parsesEachDeclaredWidget() {
        val widgets = WidgetModel.parseWidgets("server", document)
        assertEquals(1, widgets.size)
        val widget = widgets[0]
        assertEquals("server", widget.satellite)
        assertEquals("health", widget.id)
        assertEquals("Health", widget.title)
        assertEquals("activity", widget.icon)
        assertEquals("overview", widget.navigate)
        assertEquals(7, widget.blocks.size)
    }

    @Test
    fun aDocumentWithoutWidgetsHasNone() {
        assertTrue(WidgetModel.parseWidgets("server", JSONObject("{}")).isEmpty())
        assertTrue(WidgetModel.parseWidgets("server", JSONObject("""{"widgets": [{"title": "no id"}]}""")).isEmpty())
    }

    @Test
    fun bindsBlocksToThePublishedState() {
        val state = JSONObject(
            """{"health_label": "Healthy", "health_tone": "ok", "health_detail": null, "cpu_percent": 23.4,
               "cpu_tone": "neutral", "satellites": "6/7", "warning_items": [], "uptime": 3720}""",
        )
        val model = WidgetModel.bind(WidgetModel.parseWidgets("server", document)[0], state)
        assertEquals("Health", model.title)
        assertEquals(
            listOf(
                Row.Status(label = "Healthy", tone = "ok", detail = null),
                Row.Metric(label = "CPU", text = "23.4%", fraction = 0.234f, tone = "neutral"),
                Row.Metric(label = "Satellites", text = "6/7", fraction = null, tone = "neutral"),
                Row.Field(label = "Uptime", text = "1h 2m"),
                Row.Text(text = "\$literal"),
            ),
            model.rows,
        )
    }

    @Test
    fun aVisibleListGivesOneItemPerRow() {
        val state = JSONObject(
            """{"health_label": "Warning", "health_tone": "warn", "health_detail": "2 warnings",
               "warning_items": [{"title": "Disk almost full", "tone": "warn"}, {"title": "Swap in use", "tone": "warn"}]}""",
        )
        val rows = WidgetModel.bind(WidgetModel.parseWidgets("server", document)[0], state).rows
        assertEquals(Row.Status("Warning", "warn", "2 warnings"), rows[0])
        assertTrue(rows.contains(Row.Item("Disk almost full", "warn")))
        assertTrue(rows.contains(Row.Item("Swap in use", "warn")))
    }

    @Test
    fun missingStateShowsDashesNotErrors() {
        val rows = WidgetModel.bind(WidgetModel.parseWidgets("server", document)[0], null).rows
        assertEquals(Row.Status(label = "—", tone = "neutral", detail = null), rows[0])
        val cpu = rows[1] as Row.Metric
        assertEquals("—", cpu.text)
        assertNull(cpu.fraction)
    }

    @Test
    fun aMetricFractionStaysBetweenZeroAndOne() {
        val state = JSONObject("""{"cpu_percent": 180}""")
        val cpu = WidgetModel.bind(WidgetModel.parseWidgets("server", document)[0], state).rows[1] as Row.Metric
        assertEquals(1f, cpu.fraction)
    }

    @Test
    fun aWidgetKeepsItsLayoutAndSourceRoute() {
        val widgets = WidgetModel.parseWidgets(
            "server",
            JSONObject("""{"widgets": [{"id": "u", "layout": "round", "source": {"route": "usage"}, "blocks": []},
                                       {"id": "plain", "blocks": []}]}"""),
        )
        assertEquals("round", widgets[0].layout)
        assertEquals("usage", widgets[0].source)
        assertEquals("card", widgets[1].layout)
        assertEquals(null, widgets[1].source)
        assertEquals("round", WidgetModel.bind(widgets[0], null).layout)
    }
}
