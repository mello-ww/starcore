package com.starcore.mobile.widgets

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The home screen widget formats and resolves exactly like the other clients: it is checked
 * against the shared fixtures of the UI contract (contracts/ui/fixtures), not against copies.
 */
class ContractFixturesTest {
    private fun fixture(name: String): JSONObject {
        val file = listOf("../../../contracts/ui/fixtures/$name", "../../contracts/ui/fixtures/$name")
            .map(::File).first { it.isFile }
        return JSONObject(file.readText())
    }

    private fun plain(value: Any?): Any? = when (value) {
        null, JSONObject.NULL -> null
        is JSONObject -> value.keys().asSequence().associateWith { plain(value.opt(it)) }
        is JSONArray -> (0 until value.length()).map { plain(value.opt(it)) }
        is Number -> value.toDouble()
        else -> value
    }

    @Test
    fun everyFormatCaseGivesTheExpectedText() {
        val cases = fixture("formats.json").getJSONArray("cases")
        assertTrue(cases.length() > 30)
        for (index in 0 until cases.length()) {
            val case = cases.getJSONObject(index)
            val options = case.optJSONObject("options")
            val actual = WidgetFormat.format(
                value = if (case.isNull("value")) null else case.get("value"),
                format = if (case.has("format")) case.getString("format") else null,
                unit = if (case.has("unit")) case.getString("unit") else null,
                nowSeconds = options?.optDouble("now"),
                utc = options?.optBoolean("utc") ?: false,
            )
            assertEquals("case $index: $case", case.getString("expected"), actual)
        }
    }

    @Test
    fun everyVisibilityCaseMatches() {
        val cases = fixture("formats.json").getJSONArray("visible")
        for (index in 0 until cases.length()) {
            val case = cases.getJSONObject(index)
            val value = if (case.isNull("value")) null else case.get("value")
            assertEquals("visible $case", case.getBoolean("expected"), WidgetFormat.visible(value))
        }
    }

    @Test
    fun everyBindingResolvesAsExpected() {
        val bindings = fixture("bindings.json")
        val context = bindings.getJSONObject("context")
        val scope = Scope(
            data = context.opt("data"), page = context.opt("page"), params = context.opt("params"),
            value = context.opt("value"), form = context.opt("form"), state = context.opt("state"),
            sources = context.opt("sources"),
        )
        val cases = bindings.getJSONArray("resolve")
        for (index in 0 until cases.length()) {
            val case = cases.getJSONObject(index)
            val expr = if (case.isNull("expr")) null else case.get("expr")
            assertEquals("resolve $case", plain(case.opt("expected")), plain(Bindings.resolve(expr, scope)))
        }
    }
}
