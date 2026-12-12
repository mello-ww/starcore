"""Photo's upload route: a file sent from a device (the shared `upload` action) taken straight
into the library, with no copy left anywhere else."""

from http.client import HTTPConnection
from importlib import import_module
from pathlib import Path
from unittest import mock
import json
import shutil
import tempfile
import unittest

from tests.support import start_engine, stop_engine
from tests.test_photo import png


class PhotoUploadTest(unittest.TestCase):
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
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-photo-upload-"))
        self.root = self.directory / "library"
        self.satellite.config.data["storage"] = str(self.root)
        self.satellite.config.data["photo_directory"] = ""
        self.satellite.config.data["trash_retention_days"] = 30
        self.satellite.config.data["source_paths"] = []
        self.satellite.config.path = self.directory / "config.toml"

    def tearDown(self):
        shutil.rmtree(self.directory, ignore_errors=True)

    def library(self):
        return import_module("satellites.native.photo.library").library(self.satellite)

    def send(self, data: bytes, name="beach.png", method="POST", content_type="application/octet-stream"):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=10)
        try:
            connection.request(method, f"/api/satellites/photo/upload?name={name}",
                               body=data if method == "POST" else None,
                               headers={"Content-Type": content_type} if method == "POST" else {})
            response = connection.getresponse()
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            connection.close()

    def leftovers(self):
        incoming = self.root / "incoming"
        return [path.name for path in incoming.iterdir()] if incoming.is_dir() else []

    def test_an_uploaded_photo_enters_the_library_under_its_own_name(self):
        status, answer = self.send(png(8, 6), name="beach.png")

        self.assertEqual(status, 200, answer)
        self.assertTrue(answer["added"])
        photo = self.library().get(answer["id"])
        self.assertEqual(photo["filename"], "beach.png")
        self.assertTrue(self.library().original_path(photo).is_file())
        self.assertIsNone(photo["origin"])
        self.assertEqual(self.leftovers(), [], "nothing is kept beside the library's own copy")

    def test_a_file_already_in_the_library_is_answered_as_already_there(self):
        self.assertEqual(self.send(png(8, 6))[0], 200)

        status, answer = self.send(png(8, 6), name="again.png")

        self.assertEqual(status, 409)
        self.assertIn("already", answer["error"])
        self.assertEqual(self.library().count, 1)
        self.assertEqual(self.leftovers(), [])

    def test_a_binned_file_sent_again_comes_back_from_the_recycle_bin(self):
        _, first = self.send(png(8, 6))
        self.library().trash(first["id"])

        status, answer = self.send(png(8, 6))

        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["id"], first["id"])
        self.assertFalse(answer["added"])
        self.assertIsNone(self.library().get(first["id"])["trashed_at"])

    def test_a_file_moved_into_a_protected_store_is_answered_like_one_already_there(self):
        private_media = import_module("satellites.native.photo.private_media")
        with mock.patch.object(private_media, "sealed", return_value=True):
            status, answer = self.send(png(8, 6))

        self.assertEqual(status, 409)
        self.assertEqual(self.library().count, 0)
        self.assertEqual(self.leftovers(), [])
        # nothing tells the sender where it went: word for word what a duplicate is answered
        self.send(png(4, 4, b"\x10\x20\x30"), name="other.png")
        self.assertEqual(answer, self.send(png(4, 4, b"\x10\x20\x30"), name="other.png")[1])

    def test_a_file_that_is_neither_a_photo_nor_a_video_is_refused(self):
        status, answer = self.send(b"just some text", name="notes.txt")

        self.assertEqual(status, 415, answer)
        self.assertEqual(self.library().count, 0)
        self.assertEqual(self.leftovers(), [])

    def test_the_name_is_only_ever_metadata(self):
        status, answer = self.send(png(8, 6), name="..%2F..%2Fescape.png")

        self.assertEqual(status, 200, answer)
        photo = self.library().get(answer["id"])
        self.assertEqual(photo["filename"], "escape.png")
        self.assertTrue(photo["path"].startswith("photos/"))
        self.assertFalse((self.directory / "escape.png").exists())

    def test_only_a_raw_file_posted_is_taken(self):
        self.assertEqual(self.send(b"", method="GET")[0], 405)
        self.assertEqual(self.send(b'{"a": 1}', content_type="application/json")[0], 400)
        self.assertEqual(self.send(b"")[0], 400)
        self.assertEqual(self.library().count, 0)


if __name__ == "__main__":
    unittest.main()
