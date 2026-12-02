package com.starcore.mobile.widgets

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetRulesTest {
    private val widgetDocument = JSONObject(
        """{"widgets": [{"id": "health", "title": "Health",
            "blocks": [{"type": "status", "label": "${'$'}.label", "tone": "${'$'}.tone"}]}]}""",
    )
    private val listing = JSONObject(
        """{"satellites": [
            {"name": "Server", "enabled": true, "ui": {"revision": "r1"}, "state": {"label": "Healthy", "tone": "ok"}},
            {"name": "Off", "enabled": false, "ui": {"revision": "r9"}, "state": {}},
            {"name": "Plain", "enabled": true, "state": {}}
        ]}""",
    )
    private val snapshot = Snapshot(at = 1_000L, listing = listing, documents = mapOf("Server" to widgetDocument))

    @Test
    fun anInstanceConfigSurvivesItsJson() {
        val config = InstanceConfig(satellite = "Server", widgetId = "health", mono = true)
        assertEquals(config, InstanceConfig.fromJson(config.toJson()))
        assertNull(InstanceConfig.fromJson(JSONObject("""{"satellite": "Server"}""")))
    }

    @Test
    fun aSnapshotSurvivesItsJson() {
        val again = Snapshot.fromJson(snapshot.toJson())!!
        assertEquals(1_000L, again.at)
        assertEquals("r1", WidgetRules.revisions(again.listing)["Server"])
        assertEquals("health", WidgetModel.parseWidgets("Server", again.documents.getValue("Server"))[0].id)
    }

    @Test
    fun urlsEncodeTheSatelliteName() {
        assertEquals("http://box:8000/api/satellites", WidgetRules.listingUrl("http://box:8000"))
        assertEquals("http://box:8000/api/satellites/My%20Sat/ui", WidgetRules.documentUrl("http://box:8000", "My Sat"))
    }

    @Test
    fun onlyTheWidgetsOfADocumentAreKept() {
        val document = JSONObject(
            """{"title": "Big", "pages": [{"id": "overview", "blocks": []}], "icons": {"logo": {}},
                "widgets": [{"id": "health", "blocks": []}]}""",
        )
        val kept = WidgetRules.trimDocument(document)
        assertEquals(listOf("widgets"), kept.keys().asSequence().toList())
        assertEquals("health", kept.getJSONArray("widgets").getJSONObject(0).getString("id"))
    }

    @Test
    fun aDocumentWithoutWidgetsIsKeptEmptySoItIsNotFetchedAgain() {
        val kept = WidgetRules.trimDocument(JSONObject("""{"pages": []}"""))
        assertEquals(0, kept.getJSONArray("widgets").length())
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
    fun onlyEnabledSatellitesWithAnInterfaceHaveRevisions() {
        assertEquals(mapOf("Server" to "r1"), WidgetRules.revisions(listing))
    }

    @Test
    fun theChoicesAreTheWidgetsOfEnabledSatellites() {
        val choices = WidgetRules.available(snapshot)
        assertEquals(listOf("Server" to "health"), choices.map { it.satellite to it.id })
    }

    @Test
    fun aConfiguredWidgetIsReadyWithItsSatellitesState() {
        val view = WidgetRules.view(InstanceConfig("Server", "health", false), snapshot, Fetch.OK)
        view as ViewState.Ready
        assertEquals(Row.Status("Healthy", "ok", null), view.model.rows[0])
        assertEquals(false, view.stale)
        assertEquals(1_000L, view.at)
    }

    @Test
    fun anUnreachableServerKeepsTheLastStateMarkedStale() {
        val view = WidgetRules.view(InstanceConfig("Server", "health", false), snapshot, Fetch.UNREACHABLE)
        assertTrue(view is ViewState.Ready && view.stale)
    }

    @Test
    fun anExpiredSessionAsksToSignInAgain() {
        assertEquals(ViewState.SignedOut, WidgetRules.view(InstanceConfig("Server", "health", false), snapshot, Fetch.SIGNED_OUT))
    }

    @Test
    fun nothingFetchedYetIsWaiting() {
        assertEquals(ViewState.Waiting, WidgetRules.view(InstanceConfig("Server", "health", false), null, Fetch.UNREACHABLE))
    }

    @Test
    fun aDisabledSatelliteOrARemovedWidgetIsUnavailable() {
        assertEquals(ViewState.Unavailable, WidgetRules.view(InstanceConfig("Off", "health", false), snapshot, Fetch.OK))
        assertEquals(ViewState.Unavailable, WidgetRules.view(InstanceConfig("Server", "gone", false), snapshot, Fetch.OK))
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
        assertEquals(ViewState.Full, WidgetRules.view(InstanceConfig("Server", "health", false), snapshot, Fetch.FULL))
        assertEquals(ViewState.Full, WidgetRules.view(InstanceConfig("Server", "health", false), null, Fetch.FULL))
    }
}
