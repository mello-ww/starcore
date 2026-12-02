package com.starcore.mobile.widgets

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetRulesTest {
    private val catalog = JSONObject(
        """{"satellites": [
            {"name": "Status", "title": "Status", "state": {"label": "Healthy", "tone": "ok", "id": "a b"},
             "widgets": [
               {"id": "health", "title": "Health", "layout": "card",
                "blocks": [{"type": "status", "label": "${'$'}.label", "tone": "${'$'}.tone"}]},
               {"id": "usage", "title": "Usage", "layout": "round", "source": {"route": "usage"},
                "blocks": [{"type": "text", "text": "${'$'}.session"}]}
             ]}
        ], "refused": []}""",
    )
    private val snapshot = Snapshot(at = 1_000L, catalog = catalog, sources = mapOf("Status/usage" to JSONObject("""{"session": "42%"}""")))

    @Test
    fun anInstanceConfigSurvivesItsJson() {
        val config = InstanceConfig(satellite = "Status", widgetId = "health", mono = true)
        assertEquals(config, InstanceConfig.fromJson(config.toJson()))
        assertNull(InstanceConfig.fromJson(JSONObject("""{"satellite": "Status"}""")))
    }

    @Test
    fun aSnapshotSurvivesItsJson() {
        val again = Snapshot.fromJson(snapshot.toJson())!!
        assertEquals(1_000L, again.at)
        assertEquals(listOf("health", "usage"), WidgetModel.parseCatalog(again.catalog).map { it.id })
        assertEquals("42%", again.sources.getValue("Status/usage").getString("session"))
    }

    @Test
    fun forgettingAServerOnlyForgetsTheOneTheWidgetsRead() {
        assertTrue(WidgetRules.reads("http://box:8000", "http://box:8000/", "http://box:8000"))
        assertFalse(WidgetRules.reads("http://box:8000", "http://other:8000", "http://other:8000"))
        // no server held, or an address that is no origin: nothing to forget
        assertFalse(WidgetRules.reads(null, "http://box:8000", "http://box:8000"))
        assertFalse(WidgetRules.reads("http://box:8000", "not an address", null))
        // without an address, whatever is held goes
        assertTrue(WidgetRules.reads("http://box:8000", null, null))
        assertTrue(WidgetRules.reads(null, null, null))
    }

    @Test
    fun theCatalogUrlIsTheWidgetsEndpoint() {
        assertEquals("http://box:8000/api/android-widgets", WidgetRules.catalogUrl("http://box:8000"))
    }

    @Test
    fun sourceUrlResolvesAndEncodesBindings() {
        val state = JSONObject("""{"id": "a b", "n": 7}""")
        assertEquals("http://h/api/satellites/My%20Sat/items/a%20b", WidgetRules.sourceUrl("http://h", "My Sat", "items/{${'$'}.id}", state))
        assertEquals("http://h/api/satellites/Status/items/7?days=30", WidgetRules.sourceUrl("http://h", "Status", "items/{${'$'}.n}?days=30", state))
        assertEquals("http://h/api/satellites/Status/usage", WidgetRules.sourceUrl("http://h", "Status", "usage", null))
    }

    @Test
    fun sourceUrlWithAMissingBindingIsNull() {
        assertNull(WidgetRules.sourceUrl("http://h", "Status", "items/{${'$'}.missing}", JSONObject("{}")))
    }

    @Test
    fun anAnswerCodeGivesHowTheRefreshWent() {
        assertEquals(Fetch.OK, WidgetRules.outcome(200))
        assertEquals(Fetch.SIGNED_OUT, WidgetRules.outcome(401))
        assertEquals(Fetch.SIGNED_OUT, WidgetRules.outcome(403))
        assertEquals(Fetch.UNREACHABLE, WidgetRules.outcome(502))
        assertEquals(Fetch.UNREACHABLE, WidgetRules.outcome(302))
    }

    @Test
    fun aCatalogListsEveryWidgetWithItsLayout() {
        val choices = WidgetRules.available(snapshot)
        assertEquals(listOf("Status/health/card", "Status/usage/round"), choices.map { "${it.satellite}/${it.id}/${it.layout}" })
        assertEquals("usage", choices[1].source)
    }

    @Test
    fun aWidgetPlacedBeforeTheUpdateStillResolves() {
        val view = WidgetRules.view(InstanceConfig("Status", "health", false), snapshot, Fetch.OK)
        view as ViewState.Ready
        assertEquals("Health", view.model.title)
        assertEquals(Row.Status("Healthy", "ok", null), view.model.rows[0])
        assertEquals(false, view.stale)
        assertEquals(1_000L, view.at)
    }

    @Test
    fun aSourcedWidgetBindsToItsSource() {
        val view = WidgetRules.view(InstanceConfig("Status", "usage", false), snapshot, Fetch.OK)
        view as ViewState.Ready
        assertEquals(listOf(Row.Text("42%")), view.model.rows)
        assertEquals("round", view.layout)
    }

    @Test
    fun aSourcedWidgetWithoutItsSourceYetIsWaiting() {
        val bare = Snapshot(at = 1_000L, catalog = catalog, sources = emptyMap())
        assertEquals(ViewState.Waiting, WidgetRules.view(InstanceConfig("Status", "usage", false), bare, Fetch.OK))
    }

    @Test
    fun anUnreachableServerKeepsTheLastStateMarkedStale() {
        val view = WidgetRules.view(InstanceConfig("Status", "health", false), snapshot, Fetch.UNREACHABLE)
        assertTrue(view is ViewState.Ready && view.stale)
    }

    @Test
    fun anExpiredCredentialAsksToSignInAgain() {
        assertEquals(ViewState.SignedOut, WidgetRules.view(InstanceConfig("Status", "health", false), snapshot, Fetch.SIGNED_OUT))
    }

    @Test
    fun nothingFetchedYetIsWaiting() {
        assertEquals(ViewState.Waiting, WidgetRules.view(InstanceConfig("Status", "health", false), null, Fetch.UNREACHABLE))
    }

    @Test
    fun aWidgetOfASatelliteNoLongerListedIsUnavailable() {
        assertEquals(ViewState.Unavailable, WidgetRules.view(InstanceConfig("Gone", "health", false), snapshot, Fetch.OK))
        assertEquals(ViewState.Unavailable, WidgetRules.view(InstanceConfig("Status", "gone", false), snapshot, Fetch.OK))
        assertEquals(ViewState.Unavailable, WidgetRules.view(null, snapshot, Fetch.OK))
    }

    @Test
    fun theWidgetAsksForACredentialWhenItHoldsNoneOrARefusedOne() {
        assertTrue(WidgetRules.needsCredential(heldOrigin = null, widgetCredential = false, last = Fetch.OK, origin = "http://a"))
        assertTrue(WidgetRules.needsCredential("http://b", true, Fetch.OK, "http://a")) // another server
        assertTrue(WidgetRules.needsCredential("http://a", false, Fetch.OK, "http://a")) // the app's session, from before
        assertTrue(WidgetRules.needsCredential("http://a", true, Fetch.SIGNED_OUT, "http://a")) // refused
        assertTrue(WidgetRules.needsCredential("http://a", false, Fetch.FULL, "http://a")) // the server was full
        assertFalse(WidgetRules.needsCredential("http://a", true, Fetch.OK, "http://a"))
        assertFalse(WidgetRules.needsCredential("http://a", true, Fetch.UNREACHABLE, "http://a"))
    }

    @Test
    fun aFullServerShowsFull() {
        assertEquals(ViewState.Full, WidgetRules.view(InstanceConfig("Status", "health", false), snapshot, Fetch.FULL))
        assertEquals(ViewState.Full, WidgetRules.view(InstanceConfig("Status", "health", false), null, Fetch.FULL))
    }

    @Test
    fun anOwnIconComesWithItsPaths() {
        val withIcons = JSONObject(
            """{"satellites": [{"name": "Weather", "state": {}, "widgets": [],
                "icons": {"sun": {"fallback": "circle", "stroke": 1.5, "paths": ["M12 2 L12 4", "M2 12 L4 12"]},
                          "bare": {"fallback": "circle"}}}]}""",
        )
        assertEquals(OwnIcon(listOf("M12 2 L12 4", "M2 12 L4 12"), 1.5f), WidgetRules.ownIcon(withIcons, "Weather", "sun"))
        assertNull(WidgetRules.ownIcon(withIcons, "Weather", "bare"))
        assertNull(WidgetRules.ownIcon(withIcons, "Weather", "moon"))
        assertNull(WidgetRules.ownIcon(withIcons, "Weather", null))
    }
}
