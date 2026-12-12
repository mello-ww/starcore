"""Photo's shared interface (UI contract 1.2): its ui.json, and the read-only gallery routes
it binds to. Every action in the document goes to one of Photo's existing routes."""

from http.client import HTTPConnection
from pathlib import Path
import json
import re
import shutil
import tempfile
import tomllib
import unittest

from starcore import icons, ui_contract
from tests.support import every_block, start_engine, stop_engine
from tests.test_photo import png

REPO = Path(__file__).resolve().parents[2]
PHOTO_DIR = REPO / "satellites" / "native" / "photo"


def photo_document() -> dict:
    """Photo's ui.json as the Engine serves it: with the own icons its satellite.toml declares."""
    manifest = tomllib.loads((PHOTO_DIR / "satellite.toml").read_text("utf-8"))
    declared, _ = icons.load_icons(PHOTO_DIR, manifest.get("icons"))
    return ui_contract.load(PHOTO_DIR / "ui.json", icons=declared)


def routes_in(value, found=None):
    """Every route template a document names: sources, actions and media routes."""
    found = set() if found is None else found
    if isinstance(value, dict):
        for key, item in value.items():
            if key in ("route", "image", "video", "src") and isinstance(item, str):
                found.add(item)
            else:
                routes_in(item, found)
    elif isinstance(value, list):
        for item in value:
            routes_in(item, found)
    return found


class PhotoUiDocumentTest(unittest.TestCase):
    def setUp(self):
        self.document = photo_document()

    def test_the_document_is_valid_and_no_longer_a_preview(self):
        # M6: both clients open the shared interface by default; Photo's own screens stay in
        # Developer Mode until it is validated
        self.assertEqual(self.document["contract"], "starcore.ui/1.2")
        self.assertNotIn("preview", self.document)
        definition = ui_contract.UiDefinition(self.document)
        self.assertNotIn("preview", definition.describe())

    def test_every_route_it_names_is_one_of_photos_own(self):
        from satellites.native.photo import api

        known = set(api.routes())
        for template in routes_in(self.document["pages"]):
            first = re.sub(r"\{[^}]*\}", "x", template).split("?")[0].split("/")[0]
            self.assertIn(first, known, template)

    def test_it_uses_the_shared_gallery_for_the_library_and_albums(self):
        pages = self.document["pages"]
        self.assertEqual([item["page"] for item in self.document["navigation"]], ["library", "albums", "search", "map"])
        for page in ("library", "album", "trash", "search"):
            kinds = [block["type"] for block in pages[page]["blocks"]]
            self.assertIn("media-grid", kinds, page)

    def test_search_and_map_use_the_shared_blocks(self):
        pages = self.document["pages"]
        search = {block["type"]: block for block in pages["search"]["blocks"]}
        self.assertEqual(search["search"]["key"], "q")
        self.assertIn("{$state.q}", pages["search"]["source"]["route"])
        self.assertEqual(search["choice"]["key"], "kind")
        located = next(block for block in pages["map"]["blocks"] if block["type"] == "map")
        self.assertEqual((located["item"]["lat"], located["item"]["lon"]), ("$.lat", "$.lon"))
        self.assertIn("viewer", located)

    def test_it_imports_a_server_folder_through_the_existing_routes(self):
        page = self.document["pages"]["import"]
        self.assertEqual(page["source"]["route"], "gallery/import")
        forms = [block for card in page["blocks"] if card["type"] == "card" for block in card["blocks"] if block["type"] == "form"]
        self.assertEqual([form["submit"]["action"]["route"] for form in forms], ["scan", "import"])
        for form in forms:
            self.assertEqual(form["submit"]["action"]["body"], {"source": "$form.source"})
            self.assertEqual(form["fields"][0]["value"], "$.directory")
        library = self.document["pages"]["library"]["blocks"]
        self.assertIn({"navigate": "import"}, [block.get("action") for block in library if block["type"] == "button"])

    def test_the_library_takes_files_sent_from_the_device(self):
        library = self.document["pages"]["library"]["blocks"]
        actions = [block["action"] for block in library if block["type"] == "button" and "upload" in block["action"]]
        self.assertEqual(actions, [{"upload": {"multiple": True}, "route": "upload?name={$value.name}",
                                    "then": "refresh"}])

    def test_an_album_is_one_grid_in_its_own_order_not_grouped_by_month(self):
        # its photos come in the order they were added, so month headings would repeat
        grid = next(block for block in self.document["pages"]["album"]["blocks"] if block["type"] == "media-grid")
        self.assertNotIn("group", grid["item"])

    def test_the_library_grid_declares_its_rows_and_its_timeline(self):
        # change 20: justified rows everywhere photos are listed; the library alone pages back and
        # draws the date bar (an album and search results have no month stops)
        pages = self.document["pages"]
        grid = lambda page, id: next(b for b in every_block(pages[page]["blocks"]) if b.get("id") == id)
        library = grid("library", "library")
        self.assertEqual(library["shape"], "natural")
        self.assertEqual(library["item"]["ratio"], "$.ratio")
        self.assertEqual(library["more"]["previous"], "$.previous")
        self.assertEqual(library["timeline"], {"stops": "$.timeline", "at": "$.stop"})
        for page, id in (("album", "album"), ("search", "search-results")):
            other = grid(page, id)
            self.assertEqual(other["shape"], "natural", id)
            self.assertNotIn("previous", other["more"], id)
            self.assertNotIn("timeline", other, id)
        self.assertEqual(pages["library"]["offline"], {"omit": ["location", "lat", "lon", "folder"]})

    def test_the_recycle_bin_shows_the_days_each_item_has_left(self):
        grid = next(block for block in self.document["pages"]["trash"]["blocks"] if block["type"] == "media-grid")
        self.assertEqual(grid["item"]["subtitle"], "$.left")
        self.assertIn("$.left", [field["value"] for field in grid["viewer"]["fields"]])

    def test_only_the_library_and_albums_are_kept_offline(self):
        kept = sorted(name for name, page in self.document["pages"].items() if page.get("offline"))
        self.assertEqual(kept, ["album", "albums", "library"])  # never the bin, Search or Map

    def test_a_kept_page_never_keeps_a_location_or_a_path_on_the_server(self):
        # gallery items carry GPS coordinates (location) and the file's folder on the server;
        # neither may reach a phone's unencrypted offline copy
        for name in ("album", "albums", "library"):
            omit = self.document["pages"][name]["offline"]["omit"]
            self.assertTrue({"location", "folder"} <= set(omit), name)
        from satellites.native.photo import gallery
        item = gallery.item({"id": "p1", "metadata": {"gps_coordinates": "49.1, 6.2"}, "origin": str(Path.cwd())}, set())
        self.assertTrue({"location", "folder"} <= set(item))  # the fields the omissions name

    def test_the_folder_is_only_where_it_was_imported_from_on_the_server(self):
        # Folder and Show in folder hand it to the files.browse provider's locate, which takes an
        # absolute path only: a physical album's path is inside the library, never a folder
        from satellites.native.photo import gallery
        imported = str(Path(tempfile.gettempdir()) / "in")
        self.assertEqual(gallery.item({"id": "p1", "metadata": {}, "origin": imported}, set())["folder"], imported)
        self.assertEqual(gallery.item({"id": "p1", "metadata": {}, "physical_path": "Camera", "origin": imported},
                                      set())["folder"], imported)
        self.assertIsNone(gallery.item({"id": "p1", "metadata": {}, "physical_path": "Camera"}, set())["folder"])
        self.assertIsNone(gallery.item({"id": "p1", "metadata": {}, "origin": "in"}, set())["folder"])
        self.assertIsNone(gallery.item({"id": "p1", "metadata": {}}, set())["folder"])

    def test_a_phone_backed_up_photo_shows_its_physical_album_instead(self):
        from satellites.native.photo import gallery
        physical = {"Camera": "physical:cam"}
        self.assertEqual(gallery.item({"id": "p1", "metadata": {}, "physical_path": "Camera"}, set(), physical)["album"],
                         "physical:cam")
        # a path no mapping names any more is in Unsorted
        self.assertEqual(gallery.item({"id": "p1", "metadata": {}, "physical_path": "Old"}, set(), physical)["album"],
                         "physical:unsorted")
        self.assertIsNone(gallery.item({"id": "p1", "metadata": {}}, set(), physical)["album"])
        # the table comes from the configured mappings, with the ids the Albums page opens
        configured = type("Satellite", (), {"config": {"source_paths": [
            {"id": "cam", "name": "Camera", "phone_path": "DCIM/Camera", "server_path": "Camera"}]}})()
        self.assertEqual(gallery._physical_ids(configured), physical)

    def test_show_in_album_opens_the_album_page_from_every_viewer_but_the_album_s_own(self):
        found = {}
        for name, page in self.document["pages"].items():
            for block in every_block(page.get("blocks", [])):
                for entry in (block.get("viewer") or {}).get("actions", []):
                    if entry["label"] in ("Show in folder", "Show in album"):
                        found.setdefault(name, []).append((entry["label"], entry["visible"], entry["action"]))
        folder = ("Show in folder", "$.folder", {"locate": "$.folder"})
        album = ("Show in album", "$.album", {"navigate": "album", "params": {"id": "$.album"}})
        self.assertEqual(found, {"library": [folder, album], "search": [folder, album], "map": [folder, album],
                                 "album": [folder]})

    def test_it_never_reaches_the_locked_folder_itself(self):
        # no route or media of the document goes near it: it only opens Photo's own screens,
        # which ask for the PIN as they always did
        for template in routes_in(self.document["pages"]):
            self.assertNotIn("lock", template.lower(), template)

    def test_photos_move_into_the_locked_folder_only_through_the_secure_action(self):
        # wherever an active photo is shown, its viewer (and a selection, where there is one)
        # moves it through the client's own prompt - never a route, a form or a PIN field; the
        # recycle bin, whose items no longer resolve, offers none
        move = {"secure": {"capability": "media.vault", "operation": "move_in"}, "item": "$.id"}

        def moves(actions):
            return [entry for entry in actions or [] if "secure" in entry["action"]]

        found = {}
        for name, page in self.document["pages"].items():
            for block in page["blocks"]:
                if block["type"] in ("media-grid", "map"):
                    viewer = moves((block.get("viewer") or {}).get("actions"))
                    selection = moves((block.get("selection") or {}).get("actions"))
                    found[name] = (len(viewer), len(selection))
                    for entry in viewer + selection:
                        self.assertEqual({key: entry["action"][key] for key in move}, move)
                        self.assertEqual(set(entry["action"]) - {"secure", "item", "confirm", "then"}, set())
        self.assertEqual(found, {"library": (1, 1), "search": (1, 0), "map": (1, 0), "albums": (0, 0),
                                 "album": (1, 1), "trash": (0, 0), "file": (0, 0)})

    def test_every_photo_viewer_downloads_and_shares_the_original(self):
        found = {}
        for name, page in self.document["pages"].items():
            for block in page["blocks"]:
                files = [entry["action"] for entry in (block.get("viewer") or {}).get("actions", [])
                         if "download" in entry["action"] or "share" in entry["action"]]
                if block.get("viewer"):
                    found[name] = files
        original = {"name": "$.title"}
        self.assertEqual(found["library"], [{"download": "originals/{$.id}", **original}, {"share": "originals/{$.id}", **original}])
        for name in ("search", "map", "album"):
            self.assertEqual(found[name], found["library"], name)
        self.assertEqual(found["trash"], [])  # a binned photo is only restored or erased

    def test_photo_grids_carry_the_favorite_heart_on_their_tiles(self):
        hearts = {}
        for name, page in self.document["pages"].items():
            for block in page["blocks"]:
                if block["type"] == "media-grid" and "quick" in block:
                    hearts[name] = [(entry["label"], entry["visible"], entry["action"]["route"]) for entry in block["quick"]]
        toggle = [("Favorite", "$.can_favorite", "albums/favorites/photos"),
                  ("Unfavorite", "$.favorite", "albums/favorites/photos/remove")]
        self.assertEqual(hearts, {"library": toggle, "search": toggle, "album": toggle})

    def test_nothing_opens_photos_own_screens_and_a_section_tile_its_section(self):
        # P1: the settings are shared forms; S0 removed phone sync, the last thing that opened
        # Photo's own screens
        owns = []
        def walk(value):
            if isinstance(value, dict):
                if isinstance(value.get("action"), dict) and "own" in value["action"]:
                    owns.append((value.get("label"), value["action"]["own"]))
                for item in value.values():
                    walk(item)
            elif isinstance(value, list):
                for item in value:
                    walk(item)
        walk(self.document["pages"])
        self.assertEqual(owns, [])
        blocks = self.document["pages"]["albums"]["blocks"]
        settings = [block for block in every_block(blocks) if block.get("label") == "Settings"]
        self.assertEqual(settings[0]["action"], {"navigate": "settings"})
        # a Satellite Photo hosts is a tile among the albums, opened through the section action:
        # the document names none of them, and nothing about the vault is in it
        grid = next(block for block in blocks if block["type"] == "media-grid")
        self.assertEqual(grid["open"], [{"visible": "$.section", "action": {"section": "$.section"}},
                                        {"visible": "$.trash", "action": {"navigate": "trash"}},
                                        {"action": {"navigate": "album", "params": {"id": "$.id"}}}])
        # the recycle bin is a tile among the folders now, not a button of its own
        self.assertEqual([block for block in every_block(blocks) if block.get("label") == "Recycle bin"], [])
        text = json.dumps({key: value for key, value in self.document.items() if not key.startswith("_")})
        self.assertNotIn("LockedFolder", text)
        self.assertNotIn('"own": "locked"', text)
        self.assertEqual(grid["item"]["icon"], "$.icon")


    def test_settings_are_forms_saved_through_the_configuration_route(self):
        from satellites.native.photo import configuration

        page = self.document["pages"]["settings"]
        self.assertEqual(page["source"], {"route": "gallery/settings"})
        forms = []
        def walk(blocks):
            for block in blocks:
                if block["type"] == "form":
                    forms.append(block)
                walk(block.get("blocks", []))
        walk(page["blocks"])
        saved = {}
        for form in forms:
            action = form["submit"]["action"]
            self.assertEqual(action["route"], "configuration")
            self.assertEqual(action["then"], "refresh")
            key, value = action["body"]["key"], action["body"]["value"]
            self.assertIn(key, configuration.SETTINGS)
            self.assertEqual([field["key"] for field in form["fields"]], [value.removeprefix("$form.")])
            saved[key] = form["fields"][0]
        self.assertEqual(set(saved), {"source_paths", "sync_default_path", "trash_retention_days", "photo_directory"})
        rows = saved["source_paths"]
        self.assertEqual((rows["kind"], rows["value"], rows.get("required")), ("rows", "$.source_paths", None))
        self.assertEqual([(field["key"], field.get("required", False)) for field in rows["fields"]],
                         [("phone_path", True), ("server_path", True), ("name", False)])
        self.assertEqual(saved["trash_retention_days"]["kind"], "number")
        self.assertTrue(saved["sync_default_path"]["required"])
        self.assertNotIn("required", saved["photo_directory"], "an empty default import folder is allowed")


class LibraryTimelineTest(unittest.TestCase):
    """Change 20: what the Library answers for its natural rows and its timeline bar - each
    item's displayed proportions, a stop per month (or per camera) with the cursor that starts
    it, and the stop each item belongs to. On a library held in memory, as the view reads it."""

    @classmethod
    def setUpClass(cls):
        cls.engine = start_engine()  # loads the satellite package so it can be imported

    @classmethod
    def tearDownClass(cls):
        stop_engine(cls.engine)

    def setUp(self):
        from unittest import mock
        from satellites.native.photo import gallery

        self.gallery = gallery
        self.records = []
        library = mock.Mock()
        library.all.side_effect = lambda: list(self.records)
        # the stand-in has no video versions (versions.py)
        library.versions.listing.return_value = []
        library.versions.status.return_value = {"wanted": 0, "ready": 0, "limit_reached": False}
        library.versions.short_of_space.return_value = False
        for name, value in (("library", lambda satellite: library), ("_favorites", lambda satellite: set()),
                            ("_physical_ids", lambda satellite: {})):
            patcher = mock.patch.object(gallery, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def photo(self, name, taken, camera=None, **extra):
        metadata = {"camera_make": camera} if camera else {}
        return {"id": name, "filename": f"{name}.jpg", "captured_at": taken, "metadata": metadata, **extra}

    def view(self, **query):
        return self.gallery.library_view(None, **query)

    def test_an_item_carries_its_displayed_proportions(self):
        item = lambda **photo: self.gallery.item({"id": "x", **photo}, set())
        self.assertEqual(item(width=4000, height=3000)["ratio"], 1.3333)
        self.assertEqual(item(width=4000, height=3000, metadata={"orientation": 6})["ratio"], 0.75)
        self.assertEqual(item(width=1080, height=1920, media_type="video")["ratio"], 0.5625)
        self.assertIsNone(item(height=3000)["ratio"])

    def test_the_library_lists_a_stop_per_month(self):
        self.records = [self.photo("n1", "2026-11-20T10:00:00"), self.photo("n2", "2026-11-02T10:00:00"),
                        self.photo("o1", "2026-10-15T10:00:00"), self.photo("m1", "2019-03-01T10:00:00")]
        view = self.view(limit=2)
        stops = view["timeline"]
        self.assertEqual([stop["label"] for stop in stops], ["November 2026", "October 2026", "March 2019"])
        self.assertEqual([stop["mark"] for stop in stops], ["2026", "2026", "2019"])
        self.assertIsNone(stops[0]["cursor"])
        self.assertEqual([item["stop"] for item in view["items"]], ["November 2026", "November 2026"])
        self.assertIsNone(view["previous"])
        jumped = self.view(limit=2, cursor=self.gallery.paging({"limit": "2", "cursor": stops[2]["cursor"]})[1])
        self.assertEqual([item["id"] for item in jumped["items"]], ["m1"])
        self.assertEqual(jumped["items"][0]["stop"], "March 2019")
        back = self.view(limit=2, cursor=self.gallery.paging({"limit": "2", "cursor": jumped["previous"]})[1])
        self.assertEqual([item["id"] for item in back["items"]], ["n2", "o1"])
        everything = self.view(limit=2, group="all")
        self.assertEqual(everything["timeline"], stops)
        self.assertEqual([item["group"] for item in everything["items"]], [None, None])
        self.assertEqual([item["stop"] for item in everything["items"]], ["November 2026", "November 2026"])

    def test_a_label_out_of_place_opens_no_second_stop(self):
        # the same month on both sides of another (a photo's own time zone around midnight)
        stops = self.gallery._stops(["November", "December", "November"], lambda label: label,
                                    lambda label: None, lambda index: f"c{index}")
        self.assertEqual([(stop["label"], stop["cursor"]) for stop in stops], [("November", None), ("December", "c1")])

    def test_grouped_by_camera_the_stops_are_the_cameras(self):
        self.records = [self.photo("a", "2026-11-20T10:00:00", "Zeiss"), self.photo("b", "2026-11-19T10:00:00", "Acme"),
                        self.photo("c", "2026-11-18T10:00:00", "Zeiss"), self.photo("d", "2026-11-17T10:00:00")]
        view = self.view(limit=1, group="camera")
        stops = view["timeline"]
        self.assertEqual([stop["label"] for stop in stops], ["Acme", "Zeiss", "Unknown camera"])
        self.assertEqual({stop["mark"] for stop in stops}, {None})
        jumped = self.view(limit=1, group="camera", cursor=self.gallery.paging({"limit": "1", "cursor": stops[1]["cursor"]})[1])
        self.assertEqual([(item["id"], item["stop"]) for item in jumped["items"]], [("a", "Zeiss")])


class PhotoGalleryApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = start_engine(mission_control=True)
        if not cls.engine.api.running:
            stop_engine(cls.engine)
            raise unittest.SkipTest("Mission Control could not be started")
        cls.satellite = cls.engine.registry.get("Photo")

    @classmethod
    def tearDownClass(cls):
        stop_engine(cls.engine)

    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-photo-gallery-"))
        self.source = self.directory / "source"
        self.source.mkdir()
        self.satellite.config.data["storage"] = str(self.directory / "library")
        self.satellite.config.data["photo_directory"] = ""
        self.satellite.config.data["trash_retention_days"] = 30
        self.satellite.config.data["source_paths"] = []
        self.satellite.config.path = self.directory / "config.toml"

    def tearDown(self):
        shutil.rmtree(self.directory, ignore_errors=True)

    def json_request(self, path, method="GET", payload=None):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=5)
        body = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {"Content-Type": "application/json"} if body is not None else {}
        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            connection.close()

    def import_photos(self, *names):
        for index, name in enumerate(names):
            (self.source / name).write_bytes(png(8, 6, bytes([40 + index * 30, 60, 160])))
        status, payload = self.json_request("/api/satellites/photo/import", "POST", {"source": str(self.source)})
        self.assertEqual(status, 200)
        return {entry["filename"]: entry for entry in payload["photos"]}

    def test_the_library_view_shapes_each_photo_for_the_grid(self):
        photos = self.import_photos("a.png", "b.png")

        status, view = self.json_request("/api/satellites/photo/gallery")

        self.assertEqual(status, 200)
        self.assertEqual({item["id"] for item in view["items"]}, {photo["id"] for photo in photos.values()})
        item = view["items"][0]
        self.assertEqual(item["kind"], "image")
        self.assertEqual(item["dimensions"], "8 × 6")
        self.assertEqual(item["format"], "PNG")
        self.assertIsInstance(item["taken"], int)
        self.assertRegex(item["month"], r"^[A-Z][a-z]+ \d{4}$")
        self.assertEqual((item["favorite"], item["can_favorite"]), (False, True))
        self.assertTrue(view["summary"].startswith("2 items"))

    def test_favourites_and_the_recycle_bin_follow_the_existing_routes(self):
        photos = self.import_photos("a.png", "b.png")
        first, second = photos["a.png"]["id"], photos["b.png"]["id"]

        # the actions the document runs: the albums and trash routes, unchanged
        self.assertEqual(self.json_request("/api/satellites/photo/albums/favorites/photos", "POST", {"photo_id": first})[0], 200)
        self.assertEqual(self.json_request(f"/api/satellites/photo/trash/{second}", "POST")[0], 200)

        items = {item["id"]: item for item in self.json_request("/api/satellites/photo/gallery")[1]["items"]}
        self.assertEqual(list(items), [first])
        self.assertTrue(items[first]["favorite"])
        self.assertFalse(items[first]["can_favorite"])
        trash = self.json_request("/api/satellites/photo/gallery/trash")[1]
        self.assertEqual([item["id"] for item in trash["items"]], [second])
        self.assertIn("30 days", trash["note"])

    def test_albums_are_tiles_with_their_cover_and_open_as_a_grid(self):
        photos = self.import_photos("a.png")
        photo = photos["a.png"]["id"]
        status, album = self.json_request("/api/satellites/photo/albums", "POST", {"name": "Holidays"})
        self.assertEqual(status, 200)
        self.json_request(f"/api/satellites/photo/albums/{album['id']}/photos", "POST", {"photo_id": photo})

        tiles = {tile["title"]: tile for tile in self.json_request("/api/satellites/photo/gallery/albums")[1]["albums"]}
        self.assertEqual(tiles["Holidays"]["cover"], photo)
        self.assertEqual(tiles["Holidays"]["subtitle"], "1 item")
        self.assertEqual(tiles["Holidays"]["group"], "Albums")
        self.assertEqual(tiles["Favorites"]["cover"], "")  # an empty album: the client shows the placeholder

        status, detail = self.json_request(f"/api/satellites/photo/gallery/albums/{album['id']}")
        self.assertEqual(status, 200)
        self.assertEqual(detail["name"], "Holidays")
        self.assertTrue(detail["editable"])
        self.assertEqual([(item["id"], item["removable"]) for item in detail["items"]], [(photo, True)])

        favorites = self.json_request("/api/satellites/photo/gallery/albums/favorites")[1]
        self.assertFalse(favorites["editable"])

    def test_favorites_is_pinned_first_among_the_folders(self):
        mapping = [{"phone_path": "/DCIM/Camera", "server_path": "camera", "name": "Camera"}]
        status, _ = self.json_request("/api/satellites/photo/configuration", "POST", {"key": "source_paths", "value": mapping})
        self.assertEqual(status, 200)
        self.json_request("/api/satellites/photo/albums", "POST", {"name": "Holidays"})

        tiles = [(tile["title"], tile["group"]) for tile in self.json_request("/api/satellites/photo/gallery/albums")[1]["albums"]]
        # the client groups consecutive tiles, so Favorites heads the Folders group, before the
        # Locked Folder and the phone's folders
        self.assertEqual(tiles, [("Favorites", "Folders"), ("Locked Folder", "Folders"), ("Camera", "Folders"),
                                 ("Recycle bin", "Folders"), ("Holidays", "Albums")])

    def test_the_recycle_bin_is_a_folder_tile_and_empty_groups_say_what_they_hold(self):
        photos = self.import_photos("a.png", "b.png")
        view = self.json_request("/api/satellites/photo/gallery/albums")[1]
        binned = next(tile for tile in view["albums"] if tile.get("trash"))
        self.assertEqual((binned["title"], binned["subtitle"], binned["icon"], binned["group"]),
                         ("Recycle bin", "Empty", "trash-2", "Folders"))
        self.assertIn("phone folder", view["folders_hint"])
        self.assertIn("Create one", view["albums_hint"])

        self.json_request(f"/api/satellites/photo/trash/{photos['a.png']['id']}", "POST")
        self.json_request("/api/satellites/photo/albums", "POST", {"name": "Holidays"})
        view = self.json_request("/api/satellites/photo/gallery/albums")[1]
        self.assertEqual(next(tile for tile in view["albums"] if tile.get("trash"))["subtitle"], "1 item")
        self.assertIsNone(view["albums_hint"])
        # a search for albums never offers the bin, which isn't an album
        found = self.json_request("/api/satellites/photo/gallery/search?q=recycle")[1]
        self.assertEqual(found["albums"], [])

    def test_a_pick_is_added_to_an_album_with_one_save(self):
        from unittest import mock
        from satellites.native.photo.albums import AlbumStore
        photos = self.import_photos("a.png", "b.png", "c.png")
        album = self.json_request("/api/satellites/photo/albums", "POST", {"name": "Trip"})[1]
        picked = [{"provider": "Photo", "capability": "media.gallery", "id": photo["id"], "kind": "image"}
                  for photo in photos.values()]
        with mock.patch.object(AlbumStore, "_save", autospec=True, side_effect=AlbumStore._save) as save:
            status, answer = self.json_request(f"/api/satellites/photo/albums/{album['id']}/photos", "POST",
                                               {"items": picked + picked[:1]})
        self.assertEqual(status, 200)
        self.assertEqual(save.call_count, 1)
        self.assertEqual(answer["photo_ids"], [photo["id"] for photo in photos.values()])
        self.assertEqual(answer["message"], "Added 3 items.")

    def test_the_library_says_which_tools_the_server_lacks(self):
        from unittest import mock
        from satellites.native.photo import gallery, images, videos
        with mock.patch.object(images, "thumbnails_available", return_value=True),                 mock.patch.object(videos, "thumbnails_available", return_value=True):
            self.assertIsNone(gallery.tools_note())
        with mock.patch.object(images, "thumbnails_available", return_value=False),                 mock.patch.object(videos, "thumbnails_available", return_value=False):
            note = gallery.tools_note()
        self.assertIn("Pillow", note)
        self.assertIn("FFmpeg", note)
        self.assertIn("tools", self.json_request("/api/satellites/photo/gallery")[1])

    def test_exposure_is_one_line_and_dimensions_carry_the_resolution(self):
        from satellites.native.photo import gallery
        photo = {"id": "p1", "width": 4032, "height": 3024, "media_type": "image",
                 "metadata": {"megapixels": 12.2, "aperture": 1.8, "shutter_speed": "1/120", "iso": 100,
                              "focal_length": 4.25, "gps_latitude": 48.85, "gps_longitude": 2.35}}
        shown = gallery.item(photo, set())
        self.assertEqual(shown["exposure"], "f/1.8 · 1/120 s · ISO 100 · 4.25 mm")
        self.assertEqual(shown["resolution"], "4032 × 3024 · 12.2 MP")
        self.assertEqual((shown["lat"], shown["lon"]), (48.85, 2.35))
        long_exposure = gallery.item({**photo, "metadata": {"shutter_speed": "2s"}}, set())
        self.assertEqual(long_exposure["exposure"], "2 s")
        self.assertIsNone(gallery.item({"id": "p2", "metadata": {}}, set())["exposure"])
        self.assertIsNone(gallery.item({"id": "p2", "metadata": {}}, set())["lat"])

    def test_a_hosted_satellite_is_a_folder_tile_while_it_is_enabled(self):
        from starcore import capabilities
        tile = next(tile for tile in self.json_request("/api/satellites/photo/gallery/albums")[1]["albums"]
                    if tile.get("section"))
        # its title (its document's) and icon (its manifest's) from the Engine's registry, the
        # section the document opens, and nothing about what it holds (no count, no cover)
        self.assertEqual(tile, {"id": "section-LockedFolder", "title": "Locked Folder", "subtitle": "",
                                "group": "Folders", "cover": "", "icon": "lock", "section": "LockedFolder"})

        vault, _ = capabilities.provider(self.engine, "media.vault")
        self.assertIsNotNone(vault)
        before = dict(vault.config.data)
        vault.config.data["enabled"] = False
        try:
            tiles = self.json_request("/api/satellites/photo/gallery/albums")[1]["albums"]
        finally:
            vault.config.data.clear()
            vault.config.data.update(before)
        self.assertFalse([tile for tile in tiles if tile.get("section")])

    def test_an_album_keeps_the_order_photos_were_added_in(self):
        photos = self.import_photos("a.png", "b.png", "c.png", "d.png")
        album = self.json_request("/api/satellites/photo/albums", "POST", {"name": "Ordered"})[1]
        order = [photos[name]["id"] for name in ("c.png", "a.png", "d.png", "b.png")]
        for photo_id in order:
            self.json_request(f"/api/satellites/photo/albums/{album['id']}/photos", "POST", {"photo_id": photo_id})

        own = [photo["id"] for photo in self.json_request(f"/api/satellites/photo/albums/{album['id']}")[1]["photos"]]
        shared = [item["id"] for item in self.json_request(f"/api/satellites/photo/gallery/albums/{album['id']}")[1]["items"]]
        self.assertEqual(own, order)  # Photo's own screens
        self.assertEqual(shared, order)
        first = self.json_request(f"/api/satellites/photo/gallery/albums/{album['id']}?limit=3")[1]
        rest = self.json_request(f"/api/satellites/photo/gallery/albums/{album['id']}?limit=3&cursor={first['next']}")[1]
        self.assertEqual([item["id"] for item in first["items"] + rest["items"]], order)
        self.assertIsNone(rest["next"])

    def test_the_bin_says_how_long_each_item_has_left(self):
        photos = self.import_photos("old.png")
        self.json_request(f"/api/satellites/photo/trash/{photos['old.png']['id']}", "POST")
        self.satellite.config.data["trash_retention_days"] = 7
        items = self.json_request("/api/satellites/photo/gallery/trash")[1]["items"]
        self.assertEqual([item["left"] for item in items], ["7 days left"])

    def test_import_and_scan_answer_with_a_message(self):
        (self.source / "one.png").write_bytes(png(4, 4, bytes([1, 2, 3])))
        status, scanned = self.json_request("/api/satellites/photo/scan", "POST", {"source": str(self.source)})
        self.assertEqual(status, 200)
        self.assertEqual((scanned["found"], scanned["new"]), (1, 1))  # the existing fields, unchanged
        self.assertEqual(scanned["message"], "Found 1 supported file: 1 new, 0 already in the library.")
        status, imported = self.json_request("/api/satellites/photo/import", "POST", {"source": str(self.source)})
        self.assertEqual((status, imported["imported"]), (200, 1))
        self.assertEqual(imported["message"], "Imported 1 item, 0 already in the library.")
        again = self.json_request("/api/satellites/photo/import", "POST", {"source": str(self.source)})[1]
        self.assertEqual(again["message"], "Imported 0 items, 1 already in the library.")
        status, refused = self.json_request("/api/satellites/photo/import", "POST", {"source": str(self.directory / "nope")})
        self.assertEqual(status, 400)
        self.assertIn("error", refused)

    def test_the_import_page_offers_the_default_folder(self):
        status, view = self.json_request("/api/satellites/photo/gallery/import")
        self.assertEqual((status, view["directory"]), (200, ""))
        self.assertIn("JPEG", view["formats"])
        self.satellite.config.data["photo_directory"] = str(self.source)
        self.assertEqual(self.json_request("/api/satellites/photo/gallery/import")[1]["directory"], str(self.source))

    def save(self, key, value):
        return self.json_request("/api/satellites/photo/configuration", "POST", {"key": key, "value": value})

    def test_the_settings_page_reads_and_saves_each_setting(self):
        self.satellite.config.data["sync_default_path"] = "camera"
        status, view = self.json_request("/api/satellites/photo/gallery/settings")
        self.assertEqual(status, 200)
        self.assertEqual(view, {"source_paths": [], "trash_retention_days": 30, "photo_directory": "",
                                "sync_default_path": "camera"})
        self.assertEqual(self.json_request("/api/satellites/photo/gallery/settings", "POST", {})[0], 405)

        status, answer = self.save("trash_retention_days", "14")
        self.assertEqual(status, 200)
        self.assertIn("14 day(s)", answer["message"])
        status, answer = self.save("photo_directory", str(self.source))
        self.assertEqual(status, 200)
        status, answer = self.save("sync_default_path", "phone/camera")
        self.assertEqual(status, 200)
        view = self.json_request("/api/satellites/photo/gallery/settings")[1]
        self.assertEqual((view["trash_retention_days"], view["photo_directory"], view["sync_default_path"]),
                         (14, str(self.source), "phone/camera"))
        self.assertEqual(self.save("trash_retention_days", "0")[0], 400)
        self.assertEqual(self.save("photo_directory", "relative/path")[0], 400)
        self.assertEqual(self.save("sync_default_path", "")[0], 400)
        self.assertEqual(self.json_request("/api/satellites/photo/gallery/settings")[1], view, "a refused value changes nothing")

    def test_phone_folders_are_rows_added_removed_and_refused(self):
        # as the shared form sends them: every input of each row, and a bound row's id kept
        status, answer = self.save("source_paths", [
            {"phone_path": "/Pictures/Screenshots", "server_path": "screenshots", "name": ""},
            {"phone_path": "/DCIM/WhatsApp", "server_path": "whatsapp", "name": "Chats"},
        ])
        self.assertEqual(status, 200)
        self.assertEqual(answer["message"], "Saved 2 phone -> server path mapping(s).")
        rows = self.json_request("/api/satellites/photo/gallery/settings")[1]["source_paths"]
        self.assertEqual([(row["phone_path"], row["server_path"], row["name"]) for row in rows],
                         [("/Pictures/Screenshots", "screenshots", "screenshots"), ("/DCIM/WhatsApp", "whatsapp", "Chats")])
        ids = [row["id"] for row in rows]
        self.assertTrue(all(ids))
        albums = {album["title"]: album["id"] for album in self.json_request("/api/satellites/photo/gallery/albums")[1]["albums"]}
        self.assertEqual(albums["Chats"], f"physical:{ids[1]}")

        # a row removed and one added: the kept row keeps its id, so its album keeps its own
        kept = dict(rows[1], name="Chats renamed")
        status, _ = self.save("source_paths", [kept, {"phone_path": "/Movies", "server_path": "movies", "name": "Films"}])
        self.assertEqual(status, 200)
        rows = self.json_request("/api/satellites/photo/gallery/settings")[1]["source_paths"]
        self.assertEqual([row["name"] for row in rows], ["Chats renamed", "Films"])
        self.assertEqual(rows[0]["id"], ids[1])
        self.assertNotIn(rows[1]["id"], ids)
        albums = {album["title"]: album["id"] for album in self.json_request("/api/satellites/photo/gallery/albums")[1]["albums"]}
        self.assertEqual(albums["Chats renamed"], f"physical:{ids[1]}")

        # refused: nothing changes
        before = rows
        for refused in ([{"phone_path": "/a", "server_path": "/srv/absolute", "name": ""}],
                        [{"phone_path": "/a", "server_path": "../out", "name": ""}],
                        [{"phone_path": "", "server_path": "a", "name": ""}],
                        [{"phone_path": "/a", "server_path": "a", "name": ""}, {"phone_path": "/a", "server_path": "b", "name": ""}],
                        "not rows"):
            status, answer = self.save("source_paths", refused)
            self.assertEqual(status, 400, refused)
            self.assertIn("error", answer)
        self.assertEqual(self.json_request("/api/satellites/photo/gallery/settings")[1]["source_paths"], before)

        # every row removed
        status, answer = self.save("source_paths", [])
        self.assertEqual(status, 200)
        self.assertEqual(self.json_request("/api/satellites/photo/gallery/settings")[1]["source_paths"], [])

    def test_unknown_gallery_paths_and_albums_are_refused(self):
        self.assertEqual(self.json_request("/api/satellites/photo/gallery/albums/deadbeef")[0], 404)
        self.assertEqual(self.json_request("/api/satellites/photo/gallery/nope")[0], 404)
        self.assertEqual(self.json_request("/api/satellites/photo/gallery", "POST", {})[0], 405)

    def test_the_listing_offers_photos_document_as_its_interface(self):
        status, listing = self.json_request("/api/satellites")
        self.assertEqual(status, 200)
        entries = listing["satellites"] if isinstance(listing, dict) else listing
        photo = next(entry for entry in entries if entry["name"] == "Photo")
        self.assertTrue(photo["ui"]["revision"])
        self.assertNotIn("preview", photo["ui"])
        # its own page and screens are retired (P3): the document is its only interface
        self.assertIsNone(photo["page"])


    # ---------- media.gallery: what the media picker chooses from ----------

    def test_photo_provides_media_gallery_through_the_catalog(self):
        status, catalog = self.json_request("/api/catalog")
        self.assertEqual(status, 200)
        providers = catalog["capabilities"]["media.gallery"]
        self.assertEqual([provider["satellite"] for provider in providers], ["Photo"])
        self.assertEqual(providers[0]["operations"], {"list": "media", "thumbnail": "thumbnails", "resolve": "media/resolve",
                                                      "original": "media/original", "release": "media/release",
                                                      "adopt": "media/adopt"})
        self.assertEqual(catalog["contract"]["capabilities"]["media.gallery"], [1])

    def test_the_locked_folder_offers_nothing_to_pick_list_or_read(self):
        # it provides media.vault - a place to move media into, and a yes/no for one digest (sealed,
        # for the server alone) - and files.protected - a yes/no check on a path - and nothing in
        # either can list or read what the vault holds
        status, catalog = self.json_request("/api/catalog")
        self.assertEqual(status, 200)
        for name, providers in catalog["capabilities"].items():
            if name not in ("media.vault", "files.protected"):
                self.assertNotIn("LockedFolder", [provider["satellite"] for provider in providers], name)
        protected = catalog["capabilities"]["files.protected"]
        self.assertEqual([provider["satellite"] for provider in protected], ["LockedFolder"])
        self.assertEqual(protected[0]["operations"], {"check": "check"})
        vault = catalog["capabilities"]["media.vault"]
        self.assertEqual([provider["satellite"] for provider in vault], ["LockedFolder"])
        self.assertEqual(set(vault[0]["operations"]),
                         {"status", "unlock", "lock", "keep", "move_in", "biometric", "sealed"})
        self.assertFalse({"media", "media/file", "move_out", "delete", "upload", "encryption"}
                         & set(vault[0]["operations"].values()))

    def test_the_media_list_offers_the_active_library_only(self):
        photos = self.import_photos("a.png", "b.png")
        trashed = photos["b.png"]["id"]
        self.json_request(f"/api/satellites/photo/trash/{trashed}", "POST")

        status, listing = self.json_request("/api/satellites/photo/media?kinds=image")

        self.assertEqual(status, 200)
        self.assertEqual([item["id"] for item in listing["items"]], [photos["a.png"]["id"]])
        item = listing["items"][0]
        self.assertEqual(set(item), {"id", "kind", "title", "duration", "group"})  # never a path
        self.assertEqual(item["kind"], "image")
        self.assertEqual(self.json_request("/api/satellites/photo/media?kinds=video")[1]["items"], [])

    def test_picked_references_are_added_to_an_album(self):
        photos = self.import_photos("a.png", "b.png")
        album = self.json_request("/api/satellites/photo/albums", "POST", {"name": "Trip"})[1]
        items = [{"provider": "Photo", "capability": "media.gallery", "id": photos[name]["id"], "kind": "image"}
                 for name in ("a.png", "b.png")]

        status, payload = self.json_request(f"/api/satellites/photo/albums/{album['id']}/photos", "POST",
                                            {"items": items + items[:1]})

        self.assertEqual(status, 200)
        self.assertEqual(payload["photo_ids"], [photos["a.png"]["id"], photos["b.png"]["id"]])
        self.assertEqual(payload["message"], "Added 2 items.")
        # the single-photo form is unchanged
        status, _ = self.json_request(f"/api/satellites/photo/albums/{album['id']}/photos", "POST",
                                      {"photo_id": photos["a.png"]["id"]})
        self.assertEqual(status, 200)

    def test_references_from_elsewhere_or_to_hidden_photos_are_refused(self):
        photos = self.import_photos("a.png", "b.png")
        album = self.json_request("/api/satellites/photo/albums", "POST", {"name": "Trip"})[1]
        route = f"/api/satellites/photo/albums/{album['id']}/photos"
        photo_id = photos["a.png"]["id"]
        self.json_request(f"/api/satellites/photo/trash/{photos['b.png']['id']}", "POST")

        for items in ([{"provider": "Music", "capability": "media.gallery", "id": photo_id, "kind": "image"}],
                      [{"provider": "Photo", "capability": "files.browse", "id": photo_id, "kind": "image"}],
                      [{"provider": "Photo", "capability": "media.gallery", "id": photos["b.png"]["id"], "kind": "image"}],
                      [{"provider": "Photo", "capability": "media.gallery", "id": "../../etc/passwd", "kind": "image"}],
                      [], "a.png"):
            status, payload = self.json_request(route, "POST", {"items": items})
            self.assertEqual(status, 400, items)
        self.assertEqual(self.json_request(f"/api/satellites/photo/gallery/albums/{album['id']}")[1]["items"], [])

    def test_the_album_page_adds_photos_through_the_picker(self):
        document = photo_document()
        blocks = document["pages"]["album"]["blocks"]
        add = next(block for block in every_block(blocks) if block.get("label") == "Add photos")
        self.assertEqual(add["action"]["pick"]["capability"], "media.gallery")
        self.assertEqual(add["action"]["route"], "albums/{$params.id}/photos")
        self.assertEqual(add["action"]["body"], {"items": "$value"})


    # ---------- the shared Search and Map pages ----------

    def locate(self, photo_id, lat, lon, **metadata):
        """Gives a test photo GPS (and other) metadata, as an EXIF block would have."""
        from satellites.native.photo.library import library

        record = library(self.satellite).get(photo_id)
        record["metadata"].update({"gps_latitude": lat, "gps_longitude": lon, **metadata})

    def test_the_library_groups_by_month_by_camera_or_not_at_all(self):
        photos = self.import_photos("a.png", "b.png", "c.png", "d.png", "e.png")
        ids = {name: photo["id"] for name, photo in photos.items()}
        dates = {"a.png": "2026-03-01T10:00:00", "b.png": "2026-05-02T10:00:00", "c.png": "2026-05-03T10:00:00",
                 "d.png": "2026-01-04T10:00:00", "e.png": "2026-04-05T10:00:00"}
        cameras = {"a.png": ("Zeta", "One"), "b.png": ("Canon", "Canon EOS R5"), "c.png": ("Zeta", "One"),
                   "d.png": (None, None), "e.png": ("Canon", "Canon EOS R5")}
        from satellites.native.photo.library import library
        for name, photo_id in ids.items():
            record = library(self.satellite).get(photo_id)
            record["captured_at"] = dates[name]
            make, model = cameras[name]
            record["metadata"].update({"camera_make": make, "camera_model": model})

        by_month = self.json_request("/api/satellites/photo/gallery")[1]["items"]
        self.assertEqual([item["group"] for item in by_month], [item["month"] for item in by_month])
        self.assertEqual(by_month[0]["id"], ids["c.png"])  # newest first, as before

        # cameras in alphabetical order, an unknown one last, each newest first - across pages too
        expected = [("Canon EOS R5", ids["b.png"]), ("Canon EOS R5", ids["e.png"]), ("Zeta One", ids["c.png"]),
                    ("Zeta One", ids["a.png"]), ("Unknown camera", ids["d.png"])]
        whole = self.json_request("/api/satellites/photo/gallery?group=camera")[1]["items"]
        self.assertEqual([(item["group"], item["id"]) for item in whole], expected)
        first = self.json_request("/api/satellites/photo/gallery?group=camera&limit=2")[1]
        second = self.json_request(f"/api/satellites/photo/gallery?group=camera&limit=2&cursor={first['next']}")[1]
        third = self.json_request(f"/api/satellites/photo/gallery?group=camera&limit=2&cursor={second['next']}")[1]
        self.assertIsNone(third["next"])
        paged = first["items"] + second["items"] + third["items"]
        self.assertEqual([(item["group"], item["id"]) for item in paged], expected)

        # all: newest first, no headings
        flat = self.json_request("/api/satellites/photo/gallery?group=all")[1]["items"]
        self.assertEqual([item["id"] for item in flat], [item["id"] for item in by_month])
        self.assertTrue(all(item["group"] is None for item in flat))

        status, payload = self.json_request("/api/satellites/photo/gallery?group=lens")
        self.assertEqual(status, 400)
        self.assertIn("group", payload["error"])

    def test_search_waits_for_text_and_matches_the_same_fields_as_the_app(self):
        photos = self.import_photos("beach.png", "city.png")
        self.locate(photos["city.png"]["id"], None, None, camera_make="Fixture", camera_model="Zoom 9", lens_model="Wide 24")

        empty = self.json_request("/api/satellites/photo/gallery/search?q=&kind=all")[1]
        self.assertEqual((empty["items"], empty["prompt"]), ([], "Type to search your library."))

        for query, expected in (("BEACH", "beach.png"), ("zoom 9", "city.png"), ("wide", "city.png")):
            found = self.json_request(f"/api/satellites/photo/gallery/search?q={query.replace(' ', '%20')}&kind=all")[1]
            self.assertEqual([item["title"] for item in found["items"]], [expected], query)
            self.assertEqual(found["summary"], "1 result")

        none = self.json_request("/api/satellites/photo/gallery/search?q=nothing-like-this&kind=all")[1]
        self.assertEqual((none["items"], none["summary"]), ([], "No photos match your search."))

    def test_search_filters_by_kind_and_finds_albums(self):
        self.import_photos("trip-1.png")
        self.json_request("/api/satellites/photo/albums", "POST", {"name": "Summer trip"})

        found = self.json_request("/api/satellites/photo/gallery/search?q=trip&kind=video")[1]
        self.assertEqual(found["items"], [])  # no videos
        self.assertEqual([album["title"] for album in found["albums"]], ["Summer trip"])
        self.assertIsNone(found["summary"])  # the albums answer it
        self.assertEqual(len(self.json_request("/api/satellites/photo/gallery/search?q=trip&kind=image")[1]["items"]), 1)

    def test_search_never_finds_the_recycle_bin(self):
        photos = self.import_photos("gone.png")
        self.json_request(f"/api/satellites/photo/trash/{photos['gone.png']['id']}", "POST")
        self.assertEqual(self.json_request("/api/satellites/photo/gallery/search?q=gone&kind=all")[1]["items"], [])

    def test_the_map_lists_located_photos_only(self):
        photos = self.import_photos("paris.png", "nowhere.png", "broken.png", "gone.png")
        self.locate(photos["paris.png"]["id"], 48.8584, 2.2945)
        self.locate(photos["broken.png"]["id"], 123.0, 2.0)  # out of range: never placed
        self.locate(photos["gone.png"]["id"], 51.5, -0.12)
        self.json_request(f"/api/satellites/photo/trash/{photos['gone.png']['id']}", "POST")

        located = self.json_request("/api/satellites/photo/gallery/map")[1]

        self.assertEqual([(item["title"], item["lat"], item["lon"]) for item in located["items"]],
                         [("paris.png", 48.8584, 2.2945)])
        self.assertEqual(located["summary"], "1 item with a location")

    def test_an_empty_map_says_nothing_is_located(self):
        self.import_photos("plain.png")
        located = self.json_request("/api/satellites/photo/gallery/map")[1]
        self.assertEqual((located["items"], located["summary"]), ([], None))

    def test_a_cluster_preview_lists_the_newest_photos_in_its_bounds(self):
        photos = self.import_photos("a.png", "b.png", "c.png", "far.png")
        for name, lat in (("a.png", 48.80), ("b.png", 48.81), ("c.png", 48.82)):
            self.locate(photos[name]["id"], lat, 2.3)
        self.locate(photos["far.png"]["id"], 10.0, 10.0)

        status, preview = self.json_request("/api/satellites/photo/gallery/map?bbox=48.7,2.2,48.9,2.4&preview=2")
        self.assertEqual(status, 200)
        self.assertEqual(preview["count"], 3)
        self.assertEqual(len(preview["items"]), 2)
        self.assertTrue(all(item["count"] == 1 and item["cover"] == item["id"] for item in preview["items"]))
        self.assertNotIn(photos["far.png"]["id"], [item["id"] for item in preview["items"]])
        for query in ("bbox=48.7,2.2,48.9,2.4&preview=0", "bbox=48.7,2.2,48.9,2.4&preview=61", "bbox=x&preview=3"):
            self.assertEqual(self.json_request(f"/api/satellites/photo/gallery/map?{query}")[0], 400, query)


if __name__ == "__main__":
    unittest.main()
