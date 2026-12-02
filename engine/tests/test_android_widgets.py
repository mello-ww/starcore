"""A Satellite's home screen widgets: android_widgets.json, its endpoint and its device credential."""

from http.client import HTTPConnection
from pathlib import Path
from unittest import mock
import json
import shutil
import tempfile
import time
import unittest

from starcore import android_widgets, ui_contract
from starcore.android_widgets import CONTRACT, AndroidWidgets
from starcore.auth import AuthStore
from tests.support import start_engine, stop_engine

UI_WIDGET = {
    "id": "health", "title": "Status", "icon": "activity",
    "action": {"navigate": "overview"},
    "blocks": [
        {"type": "status", "label": "$.health_label", "tone": "$.health_tone"},
        {"type": "metric", "label": "CPU", "value": "$.cpu_percent", "format": "percent", "max": 100},
    ],
}


def ui_definition(widgets=(UI_WIDGET,)):
    return ui_contract.UiDefinition({"contract": "starcore.ui/1.2", "pages": [], "widgets": list(widgets)})


class AndroidWidgetsFileTest(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-android-widgets-"))

    def tearDown(self):
        shutil.rmtree(self.directory, ignore_errors=True)

    def load(self, document, ui=None, own_icons=()):
        path = self.directory / android_widgets.FILENAME
        if isinstance(document, (bytes, str)):
            path.write_bytes(document if isinstance(document, bytes) else document.encode("utf-8"))
        else:
            path.write_text(json.dumps(document), encoding="utf-8")
        return android_widgets.load(self.directory, "Sample", ui if ui is not None else ui_definition(), own_icons)

    def refused(self, document, ui=None):
        result = self.load(document, ui)
        self.assertIsInstance(result, AndroidWidgets)
        self.assertIsNone(result.widgets)
        self.assertTrue(result.error.startswith(android_widgets.FILENAME), result.error)
        return result.error

    def file(self, *widgets):
        return {"contract": CONTRACT, "widgets": list(widgets)}

    def own(self, **extra):
        return {"id": "usage", "title": "Usage", "blocks": [
            {"type": "metric", "label": "Session", "value": "$.session", "format": "percent", "max": 100}], **extra}

    def test_no_file_is_none(self):
        self.assertIsNone(android_widgets.load(self.directory, "Sample", ui_definition()))

    def test_a_valid_file_resolves_from(self):
        result = self.load(self.file({"id": "health", "from": "health", "layout": "card"}))
        self.assertIsNone(result.error)
        widget = result.widgets[0]
        self.assertEqual((widget["id"], widget["title"], widget["icon"], widget["layout"]),
                         ("health", "Status", "activity", "card"))
        self.assertEqual(widget["blocks"], UI_WIDGET["blocks"])
        self.assertNotIn("from", widget)
        self.assertNotIn("action", widget)

    def test_layout_defaults_to_card(self):
        self.assertEqual(self.load(self.file(self.own())).widgets[0]["layout"], "card")

    def test_a_widget_of_its_own_keeps_its_parts(self):
        widget = self.own(layout="round", icon="clock", source={"route": "usage?days=1"})
        result = self.load(self.file(widget))
        self.assertIsNone(result.error)
        self.assertEqual(result.widgets[0], widget)

    def test_the_contract_must_be_this_format(self):
        self.assertIn("contract", self.refused({"contract": "starcore.android-widgets/2", "widgets": []}))
        self.assertIn("contract", self.refused({"contract": "starcore.ui/1.2", "widgets": []}))

    def test_widgets_are_limited_and_ids_unique(self):
        many = [self.own(id=f"w{index}") for index in range(9)]
        self.assertIn("at most 8 widgets", self.refused(self.file(*many)))
        self.assertIn("duplicate id", self.refused(self.file(self.own(), self.own())))
        self.assertIn("id", self.refused(self.file(self.own(id="Bad Id"))))

    def test_from_needs_a_widget_of_a_valid_ui_json(self):
        self.assertIn("'nope'", self.refused(self.file({"id": "health", "from": "nope"})))
        refused_ui = ui_contract.UiDefinition(error="ui.json is invalid: x")
        self.assertIn("ui.json", self.refused(self.file({"id": "health", "from": "health"}), ui=refused_ui))
        self.assertIn("ui.json", self.refused(self.file({"id": "health", "from": "health"}), ui=False))

    def test_from_takes_only_title_and_layout(self):
        self.assertIn("'blocks'", self.refused(self.file({"id": "health", "from": "health", "blocks": []})))
        result = self.load(self.file({"id": "health", "from": "health", "title": "Server"}))
        self.assertEqual(result.widgets[0]["title"], "Server")

    def test_only_the_drawn_blocks_are_allowed(self):
        widget = self.own(blocks=[{"type": "chart", "series": "$.x"}])
        self.assertIn("chart", self.refused(self.file(widget)))

    def test_blocks_get_the_contract_checks(self):
        widget = self.own(blocks=[{"type": "metric", "label": "CPU"}])
        self.assertIn("'value'", self.refused(self.file(widget)))

    def test_dots_rules(self):
        def with_dots(**dots):
            return self.file(self.own(blocks=[{"type": "dots", **dots}]))
        self.assertIsNone(self.load(with_dots(values="$.days", max=4, rows=7)).error)
        self.assertIn("values", self.refused(with_dots()))
        self.assertIn("values", self.refused(with_dots(values=[1, 2])))
        self.assertIn("max", self.refused(with_dots(values="$.days", max=0)))
        self.assertIn("rows", self.refused(with_dots(values="$.days", rows=8)))
        self.assertIn("rows", self.refused(with_dots(values="$.days", rows=2.5)))
        self.assertIn("'size'", self.refused(with_dots(values="$.days", size=3)))

    def test_unknown_layout_refused(self):
        self.assertIn("layout", self.refused(self.file(self.own(layout="ring"))))

    def test_unknown_icon_refused_and_own_icons_known(self):
        self.assertIn("icon", self.refused(self.file(self.own(icon="logo"))))
        result = self.load(self.file(self.own(icon="logo")), own_icons={"logo": {"fallback": "box"}})
        self.assertIsNone(result.error)

    def test_unknown_keys_refused(self):
        self.assertIn("'buttons'", self.refused(self.file(self.own(buttons=[]))))
        self.assertIn("'extra'", self.refused({"contract": CONTRACT, "widgets": [], "extra": 1}))

    def test_a_larger_file_is_refused(self):
        self.assertIn("KB", self.refused(b" " * (android_widgets.LIMITS["file_bytes"] + 1)))

    def test_invalid_json_is_refused(self):
        self.assertIn("JSON", self.refused("{not json"))

    def test_a_value_of_the_wrong_kind_is_refused_not_raised(self):
        # a list or an object where a name is expected: a refusal with its place, never an error
        # that would stop the Satellite, or the Engine, from loading
        for widget in ({"id": [], "blocks": []}, {"id": {}, "blocks": []},
                       self.own(icon=[]), self.own(icon={}),
                       self.own(blocks=[{"type": []}]), self.own(blocks=[{"type": {}}]),
                       {"id": "health", "from": []}, self.own(layout={})):
            self.assertIn("widgets[0]", self.refused(self.file(widget)), widget)

    def test_a_file_that_cannot_be_checked_is_refused(self):
        with mock.patch.object(android_widgets, "validate", side_effect=RuntimeError("boom")):
            error = self.refused(self.file(self.own()))
        self.assertIn("could not be checked", error)
        self.assertNotIn("boom", error)

    def test_route_matches(self):
        self.assertTrue(android_widgets.route_matches("timers/{$.id}", ["timers", "7"]))
        self.assertFalse(android_widgets.route_matches("timers/{$.id}", ["timers", "7", "x"]))
        self.assertTrue(android_widgets.route_matches("item-{$.id}", ["item-3"]))
        self.assertFalse(android_widgets.route_matches("item-{$.id}", ["other"]))
        self.assertTrue(android_widgets.route_matches("usage", ["usage"]))
        self.assertFalse(android_widgets.route_matches("usage", ["usage2"]))

    def test_source_routes_keep_their_query(self):
        result = self.load(self.file(self.own(source={"route": "contributions?days=30"}),
                                     {"id": "health", "from": "health"}))
        self.assertEqual(android_widgets.source_routes(result), ["contributions?days=30"])
        self.assertEqual(android_widgets.source_routes(None), [])

    def test_request_matches_path_and_query(self):
        matches = android_widgets.request_matches
        self.assertTrue(matches("contributions?days=30", ["contributions"], "days=30"))
        self.assertFalse(matches("contributions?days=30", ["contributions"], ""))
        self.assertFalse(matches("contributions?days=30", ["contributions"], "days=30&path=/"))
        self.assertTrue(matches("entries", ["entries"], ""))
        self.assertFalse(matches("entries", ["entries"], "path=/etc"))
        self.assertTrue(matches("items/{$.id}?n={$.n}", ["items", "7"], "n=3"))
        self.assertFalse(matches("items/{$.id}?n={$.n}", ["items", "7"], "n=3&x=1"))

    def test_bindings_in_one_segment_or_one_parameter(self):
        route, matches = android_widgets.route_matches, android_widgets.request_matches
        self.assertTrue(route("{$.a}{$.b}", ["xy"]))
        self.assertFalse(route("{$.a}{$.b}", ["x"]))  # each binding stands for at least one character
        self.assertTrue(route("a-{$.a}-b-{$.b}-c", ["a-1-b-2-c"]))
        self.assertFalse(route("a-{$.a}-b-{$.b}-c", ["a--b-2-c"]))
        self.assertFalse(route("a-{$.a}-b", ["a-1-b-b-"]))
        self.assertTrue(route("a-{$.a}-b", ["a-1-b-b"]))
        # a value never holds the separator: an encoded '/' in a segment, an '&' in the query
        self.assertFalse(route("timers/{$.id}", ["timers", "7/x"]))
        self.assertTrue(matches("q?a={$.a}&b=2", ["q"], "a=1&b=2"))
        self.assertFalse(matches("q?a={$.a}&b=2", ["q"], "a=1&b=2&b=3"))
        self.assertFalse(matches("q?a={$.a}&b=2", ["q"], "a=1&c=3&b=2"))
        self.assertFalse(matches("q?a={$.a}", ["q"], "a="))
        self.assertTrue(matches("q?a={$.a}-{$.b}", ["q"], "a=1-2"))
        self.assertFalse(matches("q?a={$.a}-{$.b}", ["q"], "a=1-"))
        # a binding's own text may hold a separator: it is not one of the template's
        self.assertTrue(matches("q?a={$.x&y}", ["q"], "a=1"))
        self.assertTrue(route("items/{$.a/b}", ["items", "7"]))

    def test_matching_a_long_request_stays_fast(self):
        # several bindings in one parameter or segment made the comparison's time grow with a
        # power of the request's length: a request line of 64 KB kept a thread busy for hours
        started = time.perf_counter()
        self.assertFalse(android_widgets.request_matches("q?a={$.a}-{$.b}-{$.c}", ["q"], "a=" + "-" * 3000 + "&"))
        self.assertFalse(android_widgets.route_matches("{$.a}{$.b}{$.c}{$.d}{$.e}x", ["y" * 400]))
        self.assertFalse(android_widgets.request_matches("q?a={$.a}-{$.b}-{$.c}", ["q"], "a=" + "-" * 60000 + "&"))
        self.assertLess(time.perf_counter() - started, 1.0)


class EngineTestCase(unittest.TestCase):
    """A running Engine with a signed-in administrator, and Status given home screen widgets."""

    WIDGETS = [{"id": "health", "layout": "card", "title": "Status",
                "blocks": [{"type": "status", "label": "$.health_label", "tone": "$.health_tone"}]}]

    def setUp(self):
        self.engine = start_engine(mission_control=True)
        if not self.engine.api.running:
            stop_engine(self.engine)
            raise unittest.SkipTest("Mission Control could not be started")
        self.status = self.engine.registry.get("Status")
        if self.status is None:
            stop_engine(self.engine)
            raise unittest.SkipTest("Status did not load")
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-widgets-"))
        self.engine.auth = AuthStore(self.directory / "auth.json")
        self.token = self.engine.auth.bootstrap("admin", "a very good password")
        self.status.android_widgets = AndroidWidgets(widgets=json.loads(json.dumps(self.WIDGETS)))

    def tearDown(self):
        self.status.config.data.pop("enabled", None)
        stop_engine(self.engine)
        shutil.rmtree(self.directory, ignore_errors=True)

    def request(self, path, method="GET", payload=None, token=None):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=30)
        headers = {}
        body = None
        if payload is not None:
            body = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        token = self.token if token is None else token
        if token:
            headers["Authorization"] = f"Bearer {token}"
        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
            raw = response.read()
        finally:
            connection.close()
        try:
            return response.status, json.loads(raw) if raw else {}
        except ValueError:
            return response.status, {}

    def listed(self, payload):
        return {entry["name"]: entry for entry in payload.get("satellites", [])}


class SatelliteFilesTest(unittest.TestCase):
    """Every android_widgets.json shipped in the repository is valid."""

    EXPECTED = {"status": {"health"}, "music": {"tracks", "tracks-pill", "library"}, "photo": {"photos", "library"},
                "file_explorer": {"storage"}}

    def test_every_shipped_file_is_valid(self):
        from starcore import icons as icon_files
        import tomllib
        root = Path(__file__).resolve().parents[2] / "satellites"
        found = {}
        for directory in sorted(root.glob("*/*")):
            if not (directory / android_widgets.FILENAME).is_file():
                continue
            with open(directory / "satellite.toml", "rb") as file:
                manifest = tomllib.load(file)
            own, _ = icon_files.load_icons(directory, manifest.get("icons"))
            ui = ui_contract.load_definition(directory, manifest["name"], icons=own)
            widgets = android_widgets.load(directory, manifest["name"], ui, own)
            self.assertIsNone(widgets.error, directory.name)
            found[directory.name] = {widget["id"] for widget in widgets.widgets}
        self.assertEqual(found, self.EXPECTED)


class AndroidWidgetsApiTest(EngineTestCase):
    def test_status_serves_its_home_screen_widget(self):
        status, payload = self.request("/api/android-widgets")
        self.assertEqual(status, 200)
        entry = self.listed(payload)["Status"]
        self.assertEqual(entry["widgets"], self.WIDGETS)
        self.assertEqual(entry["title"], "Status")
        self.assertIn("icon_name", entry)
        self.assertIn("icons", entry)
        _, listing = self.request("/api/satellites")
        state = {item["name"]: item for item in listing["satellites"]}["Status"]["state"]
        self.assertEqual(entry["state"].keys(), state.keys())

    def test_only_satellites_with_widgets_are_listed(self):
        _, payload = self.request("/api/android-widgets")
        listed = self.listed(payload)
        self.assertIn("Status", listed)
        self.assertNotIn("LockedFolder", listed)
        without = [name for name in (satellite.manifest.name for satellite in self.engine.registry.all())
                   if self.engine.registry.get(name).android_widgets is None]
        self.assertTrue(without)
        self.assertFalse(set(without) & set(listed))
        self.assertEqual(payload["refused"], [])

    def test_disabled_satellite_is_left_out(self):
        self.status.config.data["enabled"] = False
        _, payload = self.request("/api/android-widgets")
        self.assertNotIn("Status", self.listed(payload))

    def test_a_refused_file_is_listed_with_its_reason(self):
        self.status.android_widgets = AndroidWidgets(error="android_widgets.json is invalid: x")
        _, payload = self.request("/api/android-widgets")
        self.assertNotIn("Status", self.listed(payload))
        self.assertEqual(payload["refused"], [{"name": "Status", "error": "android_widgets.json is invalid: x"}])

    def test_a_session_reads_it_and_no_session_does_not(self):
        status, _ = self.request("/api/android-widgets", token="")
        self.assertEqual(status, 401)

    def test_rediscovery_reads_it_again(self):
        fresh = AndroidWidgets(widgets=[])
        with mock.patch("starcore.android_widgets.load", return_value=fresh) as load:
            self.engine.rediscover()
        names = [call.args[1] for call in load.call_args_list]
        self.assertIn("Status", names)
        self.assertEqual(len(names), len(set(names)))
        status_call = next(call for call in load.call_args_list if call.args[1] == "Status")
        self.assertIs(status_call.args[2], self.status.ui)
        self.assertIs(self.status.android_widgets, fresh)


class WidgetCredentialTest(EngineTestCase):
    WIDGETS = [{"id": "load", "layout": "card", "title": "Load", "source": {"route": "metrics?x=1"},
                "blocks": [{"type": "text", "text": "$.cpu"}]}]

    def credential(self, token=None, capability=android_widgets.DEVICE_KIND):
        return self.request("/api/auth/devices", "POST", {"capability": capability, "device_name": "Phone"}, token)

    def widget_token(self):
        status, payload = self.credential()
        self.assertEqual(status, 200, payload)
        return payload["token"], payload["session_id"]

    def test_a_session_gets_a_widget_credential(self):
        status, payload = self.credential()
        self.assertEqual(status, 200)
        self.assertEqual(payload["capability"], "android-widgets")
        self.assertEqual(payload["kind"], "device")
        self.assertIsNone(payload["expires"])
        self.assertNotIn("provider", payload)
        self.assertTrue(payload["token"])

    def test_a_device_credential_cannot_ask_for_one(self):
        token, _ = self.widget_token()
        status, _ = self.credential(token=token)
        # refused before the handler, as any device credential outside its routes
        self.assertEqual(status, 403)

    def test_widget_credential_reads_the_endpoint(self):
        token, _ = self.widget_token()
        status, payload = self.request("/api/android-widgets", token=token)
        self.assertEqual(status, 200)
        self.assertIn("Status", self.listed(payload))

    def test_widget_credential_reaches_only_declared_sources(self):
        token, _ = self.widget_token()
        self.assertEqual(self.request("/api/satellites/status/metrics?x=1", token=token)[0], 200)
        for path in ("/api/satellites/status/history", "/api/satellites/status/metrics/extra",
                     "/api/satellites/status", "/api/satellites/status/ui", "/api/satellites",
                     "/api/status", "/api/catalog", "/api/auth/sessions", "/api/configuration"):
            self.assertEqual(self.request(path, token=token)[0], 403, path)

    def test_widget_credential_needs_the_declared_query(self):
        token, _ = self.widget_token()
        self.assertEqual(self.request("/api/satellites/status/metrics?x=1", token=token)[0], 200)
        for path in ("/api/satellites/status/metrics", "/api/satellites/status/metrics?x=2",
                     "/api/satellites/status/metrics?x=1&path=/etc", "/api/satellites/status/metrics?path=/etc"):
            self.assertEqual(self.request(path, token=token)[0], 403, path)

    def test_a_source_without_a_query_takes_none(self):
        self.status.android_widgets = AndroidWidgets(widgets=[{**self.WIDGETS[0], "source": {"route": "metrics"}}])
        token, _ = self.widget_token()
        self.assertEqual(self.request("/api/satellites/status/metrics", token=token)[0], 200)
        self.assertEqual(self.request("/api/satellites/status/metrics?path=/etc", token=token)[0], 403)

    def test_a_binding_never_stands_for_a_core_segment(self):
        # a route that is all binding matches any one segment: never the Core's own below a
        # Satellite (its ui document, its assets, its lifecycle controls)
        self.status.android_widgets = AndroidWidgets(widgets=[
            {**self.WIDGETS[0], "source": {"route": "{$.route}"}},
            {**self.WIDGETS[0], "id": "two", "source": {"route": "{$.route}/{$.file}"}}])
        token, _ = self.widget_token()
        self.assertEqual(self.request("/api/satellites/status/metrics", token=token)[0], 200)
        for path in ("/api/satellites/status/ui", "/api/satellites/status/assets/page.js",
                     "/api/satellites/status/enable", "/api/satellites/status/reload"):
            self.assertEqual(self.request(path, token=token)[0], 403, path)

    def test_widget_credential_is_get_only(self):
        token, _ = self.widget_token()
        self.assertEqual(self.request("/api/satellites/status/metrics?x=1", "POST", {}, token=token)[0], 403)

    def test_disabled_satellite_source_is_refused(self):
        token, _ = self.widget_token()
        self.status.config.data["enabled"] = False
        self.assertEqual(self.request("/api/satellites/status/metrics?x=1", token=token)[0], 403)

    def test_revoked_widget_credential_is_refused(self):
        token, session_id = self.widget_token()
        status, _ = self.request("/api/auth/sessions/revoke", "POST", {"session_id": session_id})
        self.assertEqual(status, 200)
        self.assertEqual(self.request("/api/android-widgets", token=token)[0], 401)

    def test_backup_credential_still_works_as_before(self):
        if self.engine.registry.get("Photo") is None:
            self.skipTest("Photo did not load")
        status, payload = self.credential(capability="media.sync")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["provider"], "Photo")
        self.assertEqual(self.request("/api/android-widgets", token=payload["token"])[0], 403)


if __name__ == "__main__":
    unittest.main()
