"""A Satellite's home screen widgets: android_widgets.json, its endpoint and its device credential."""

from pathlib import Path
import json
import shutil
import tempfile
import unittest

from starcore import android_widgets, ui_contract
from starcore.android_widgets import CONTRACT, AndroidWidgets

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

    def test_route_matches(self):
        self.assertTrue(android_widgets.route_matches("timers/{$.id}", ["timers", "7"]))
        self.assertFalse(android_widgets.route_matches("timers/{$.id}", ["timers", "7", "x"]))
        self.assertTrue(android_widgets.route_matches("item-{$.id}", ["item-3"]))
        self.assertFalse(android_widgets.route_matches("item-{$.id}", ["other"]))
        self.assertTrue(android_widgets.route_matches("usage", ["usage"]))
        self.assertFalse(android_widgets.route_matches("usage", ["usage2"]))

    def test_source_routes_drop_the_query(self):
        result = self.load(self.file(self.own(source={"route": "contributions?days=30"}),
                                     {"id": "health", "from": "health"}))
        self.assertEqual(android_widgets.source_routes(result), ["contributions"])
        self.assertEqual(android_widgets.source_routes(None), [])


if __name__ == "__main__":
    unittest.main()
