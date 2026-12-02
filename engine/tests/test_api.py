from http.client import HTTPConnection
from pathlib import Path
from unittest import mock
import contextlib
import io
import json
import shutil
import tempfile
import time
import unittest

from starcore.api.response import RawBody
from starcore.auth import AuthStore
from tests.support import start_engine, stop_engine


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = start_engine(mission_control=True)
        if not cls.engine.api.running:
            stop_engine(cls.engine)
            raise unittest.SkipTest("Mission Control could not be started")

    @classmethod
    def tearDownClass(cls):
        stop_engine(cls.engine)

    def request(self, path, method="GET"):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=5)
        try:
            connection.request(method, path)
            response = connection.getresponse()
            return response.status, response.headers.get("Content-Type", ""), response.read().decode("utf-8")
        finally:
            connection.close()

    def json_request(self, path, method="GET", payload=None):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=5)
        body = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {"Content-Type": "application/json"} if body is not None else {}

        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
            content_type = response.headers.get("Content-Type", "")
            self.assertIn("application/json", content_type)
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            connection.close()

    def test_status_endpoint_returns_core_state(self):
        status, payload = self.json_request("/api/status")

        self.assertEqual(status, 200)
        self.assertEqual(payload["engine"], "StarCore")
        self.assertTrue(payload["running"])
        self.assertTrue(payload["mission_control"]["running"])
        self.assertTrue(payload["mission_control"]["url"].startswith("http://127.0.0.1:"))

    def test_satellites_endpoint_lists_loaded_satellites(self):
        status, payload = self.json_request("/api/satellites")
        names = [satellite["name"] for satellite in payload["satellites"]]

        self.assertEqual(status, 200)
        self.assertEqual(names, [satellite.manifest.name for satellite in self.engine.registry.all()])

        for satellite in payload["satellites"]:
            self.assertIn(satellite["type"], ("native", "link"))
            self.assertIsInstance(satellite["enabled"], bool)
            self.assertIsInstance(satellite["commands"], list)
            self.assertIsInstance(satellite["state"], dict)

    def test_single_satellite_endpoint_ignores_case(self):
        expected = self.engine.registry.all()[0].manifest.name
        status, payload = self.json_request(f"/api/satellites/{expected.lower()}")

        self.assertEqual(status, 200)
        self.assertEqual(payload["name"], expected)

    def test_unknown_satellite_returns_404(self):
        status, payload = self.json_request("/api/satellites/does-not-exist")

        self.assertEqual(status, 404)
        self.assertIn("does-not-exist", payload["error"])

    def test_satellite_endpoint_without_a_name_returns_404(self):
        status, payload = self.json_request("/api/satellites/")

        self.assertEqual(status, 404)
        self.assertIn("error", payload)

    def test_commands_endpoint_exposes_command_metadata(self):
        status, payload = self.json_request("/api/commands")
        commands = {command["name"]: command for command in payload["commands"]}

        self.assertEqual(status, 200)
        self.assertEqual(commands["help"]["source"], "core")
        self.assertNotEqual(commands["status"]["source"], "core")
        self.assertTrue(commands["status"]["description"])

    def test_unknown_endpoint_returns_404(self):
        status, payload = self.json_request("/api/nothing-here")

        self.assertEqual(status, 404)
        self.assertIn("error", payload)

    def test_write_methods_are_rejected_on_read_only_endpoints(self):
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            status, payload = self.json_request("/api/status", method=method)
            self.assertEqual(status, 405)
            self.assertIn("read-only", payload["error"])

    def test_execute_runs_a_registered_command(self):
        status, payload = self.json_request("/api/commands/execute", method="POST", payload={"command": "version"})

        self.assertEqual(status, 200)
        self.assertIsNone(payload["error"])
        self.assertIn("StarCore CLI", payload["output"])

    def test_execute_passes_arguments_through_like_the_cli(self):
        status, payload = self.json_request("/api/commands/execute", method="POST", payload={"command": "help version"})

        self.assertEqual(status, 200)
        self.assertIn("Display the current StarCore version.", payload["output"])

    def test_execute_reports_an_unknown_command_without_failing(self):
        status, payload = self.json_request("/api/commands/execute", method="POST", payload={"command": "not-a-command"})

        self.assertEqual(status, 200)
        self.assertIsNone(payload["error"])
        self.assertIn("not found in registry", payload["output"])

    def test_execute_rejects_a_missing_command_field(self):
        status, payload = self.json_request("/api/commands/execute", method="POST", payload={})

        self.assertEqual(status, 400)
        self.assertIn("error", payload)

    def test_execute_rejects_an_empty_command(self):
        status, payload = self.json_request("/api/commands/execute", method="POST", payload={"command": "   "})

        self.assertEqual(status, 400)

    def test_execute_rejects_malformed_json(self):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=5)
        try:
            connection.request("POST", "/api/commands/execute", body=b"{not json",
                                headers={"Content-Type": "application/json"})
            response = connection.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
        finally:
            connection.close()

        self.assertEqual(response.status, 400)
        self.assertIn("error", payload)

    def test_execute_via_get_is_rejected(self):
        status, payload = self.json_request("/api/commands/execute", method="GET")

        self.assertEqual(status, 405)
        self.assertIn("error", payload)

    def test_frontend_is_served(self):
        status, content_type, body = self.request("/")

        self.assertEqual(status, 200)
        self.assertIn("text/html", content_type)
        self.assertIn("Mission Control", body)

    def test_frontend_assets_are_served(self):
        for path, expected_type in (("/app.js", "javascript"), ("/style.css", "text/css")):
            status, content_type, _ = self.request(path)
            self.assertEqual(status, 200)
            self.assertIn(expected_type, content_type)

    def test_missing_asset_returns_404(self):
        status, _, _ = self.request("/does-not-exist.js")

        self.assertEqual(status, 404)

    def test_paths_outside_the_frontend_are_refused(self):
        status, _, body = self.request("/../engine/config.toml")

        self.assertIn(status, (403, 404))
        self.assertNotIn("[server]", body)

    def test_an_unexpected_failure_keeps_its_text_on_the_server(self):
        def fail():
            raise RuntimeError("C:/secret/path could not be opened")

        original = self.engine.rediscover
        self.engine.rediscover = fail
        trace = io.StringIO()
        try:
            with contextlib.redirect_stderr(trace):
                status, payload = self.json_request("/api/catalog/rediscover", method="POST", payload={})
        finally:
            self.engine.rediscover = original

        self.assertEqual(status, 500)
        self.assertEqual(payload, {"error": "internal error"})
        self.assertIn("C:/secret/path", trace.getvalue())  # the owner still sees what happened


class ClientLeftTest(unittest.TestCase):
    """A client that goes away while its answer is sent is not a failure of the server."""

    def handler(self, responded: bool):
        from starcore.api.server import RequestHandler

        handler = RequestHandler.__new__(RequestHandler)
        handler.command = "GET"
        handler.path = "/api/satellites/Music/connect/events?device=x"
        handler._responded = responded
        handler.sent = []
        handler._send_json = lambda payload, status=200, **_: handler.sent.append((status, payload))
        return handler

    def report(self, handler, error):
        trace = io.StringIO()
        with contextlib.redirect_stderr(trace):
            try:
                raise error
            except Exception:
                handler._internal_error()
        return trace.getvalue()

    def test_a_broken_pipe_while_answering_is_not_reported(self):
        for error in (BrokenPipeError(32, "Broken pipe"), ConnectionResetError(104, "reset"), ConnectionAbortedError()):
            handler = self.handler(responded=True)
            self.assertEqual(self.report(handler, error), "")
            self.assertEqual(handler.sent, [])

    def test_a_lost_connection_before_any_answer_is_still_reported(self):
        # the Satellite's own outbound call failed: that is the server's to look at
        handler = self.handler(responded=False)
        trace = self.report(handler, ConnectionResetError(104, "reset"))
        self.assertIn("failed unexpectedly", trace)
        self.assertEqual(handler.sent, [(500, {"error": "internal error"})])


class RefusedBodyTest(unittest.TestCase):
    """A request refused before its body was read still gets its answer: closing on bytes
    nobody read resets the connection, and the client lost the refusal with it."""

    def setUp(self):
        self.engine = start_engine(mission_control=True)
        if not self.engine.api.running:
            stop_engine(self.engine)
            raise unittest.SkipTest("Mission Control could not be started")
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-refused-"))
        self.engine.auth = AuthStore(self.directory / "auth.json")
        self.engine.auth.bootstrap("admin", "a very good password")

    def tearDown(self):
        stop_engine(self.engine)
        shutil.rmtree(self.directory, ignore_errors=True)

    def test_a_post_without_a_session_gets_its_401_whatever_it_sent(self):
        # about one answer in a hundred was lost at this size: a thousand tries, none lost
        body = json.dumps({"command": "x" * 100_000}).encode("utf-8")
        for _ in range(1000):
            connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=10)
            try:
                connection.request("POST", "/api/commands/execute", body=body,
                                   headers={"Content-Type": "application/json", "Authorization": "Bearer not-a-token"})
                self.assertEqual(connection.getresponse().status, 401)
            finally:
                connection.close()

    def handler(self, body: bytes, length=None, expect=None):
        from starcore.api.server import RequestHandler

        handler = RequestHandler.__new__(RequestHandler)
        handler.headers = {"Content-Length": str(len(body) if length is None else length)}
        if expect:
            handler.headers["Expect"] = expect
        handler.rfile = io.BufferedReader(io.BytesIO(body))
        handler.connection = mock.Mock()
        return handler

    def test_a_small_body_is_read_and_thrown_away(self):
        handler = self.handler(b"x" * 200_000)
        handler._discard_refused_body()
        self.assertEqual(handler.rfile.read(), b"")
        handler.connection.settimeout.assert_called_with(None)  # the timeout is taken off again

    def test_a_large_body_is_left_unread(self):
        from starcore.api import server

        handler = self.handler(b"x" * (server.REFUSED_BODY_LIMIT + 1))
        handler._discard_refused_body()
        self.assertEqual(len(handler.rfile.read()), server.REFUSED_BODY_LIMIT + 1)

    def test_a_client_waiting_for_100_continue_sent_nothing_to_read(self):
        handler = self.handler(b"", length=1000, expect="100-continue")
        handler._discard_refused_body()
        handler.connection.settimeout.assert_not_called()

    def test_a_body_that_never_comes_or_a_bad_length_is_given_up_on(self):
        handler = self.handler(b"x" * 10, length=1000)  # the client stopped sending
        handler._discard_refused_body()
        for length in ("abc", "-5", "0"):
            handler = self.handler(b"xyz", length=length)
            handler._discard_refused_body()
            self.assertEqual(handler.rfile.read(), b"xyz")


class RawBodyTest(unittest.TestCase):
    """What the server reads of a streamed body a route answered before reading."""

    def body(self, data: bytes) -> RawBody:
        return RawBody(io.BytesIO(data), len(data))

    def test_drain_reads_what_is_left(self):
        raw = self.body(b"x" * 200_000)
        self.assertTrue(raw.untouched)
        raw.read(10)
        self.assertFalse(raw.untouched)
        self.assertTrue(raw.drain(1_000_000))
        self.assertTrue(raw.finished)

    def test_drain_leaves_a_body_larger_than_its_limit(self):
        raw = self.body(b"x" * 1000)
        self.assertFalse(raw.drain(999))
        self.assertTrue(raw.untouched)

    def test_drain_stops_where_the_body_was_cut(self):
        raw = RawBody(io.BytesIO(b"x" * 10), 100)
        self.assertFalse(raw.drain(1000))
        self.assertTrue(raw.cut)


class ShutdownTest(unittest.TestCase):
    """Each test starts its own engine, since shutdown is destructive."""

    def request(self, engine, path, method="GET"):
        connection = HTTPConnection("127.0.0.1", engine.api.port, timeout=5)
        try:
            connection.request(method, path)
            response = connection.getresponse()
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            connection.close()

    def wait_until(self, predicate, timeout=2.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if predicate():
                return True
            time.sleep(0.05)
        return predicate()

    def test_shutdown_stops_the_core_and_mission_control(self):
        engine = start_engine(mission_control=True)

        status, payload = self.request(engine, "/api/shutdown", method="POST")
        self.assertEqual(status, 200)
        self.assertIn("shutting down", payload["message"])

        self.assertTrue(self.wait_until(lambda: not engine.status()["running"]))
        self.assertTrue(self.wait_until(lambda: not engine.api.running))
        self.assertTrue(engine.stopped.is_set())

    def test_shutdown_via_get_is_rejected(self):
        engine = start_engine(mission_control=True)
        try:
            status, payload = self.request(engine, "/api/shutdown", method="GET")
            self.assertEqual(status, 405)
            self.assertIn("error", payload)
        finally:
            stop_engine(engine)


class RestartTest(unittest.TestCase):
    """Each test starts its own engine, since restart is destructive too.

    Actually re-exec'ing the interpreter (os.execv) only happens in the
    process entrypoint (starcore.cli.main.main()), not here - these tests
    cover everything up to that point: the API accepts the request, and it
    reuses engine.stop() (via request_restart()) rather than a second
    shutdown implementation, and leaves restart_requested set so the
    entrypoint knows to re-exec instead of exiting for good.
    """

    def request(self, engine, path, method="GET"):
        connection = HTTPConnection("127.0.0.1", engine.api.port, timeout=5)
        try:
            connection.request(method, path)
            response = connection.getresponse()
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            connection.close()

    def wait_until(self, predicate, timeout=2.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if predicate():
                return True
            time.sleep(0.05)
        return predicate()

    def test_restart_stops_the_core_and_flags_a_restart(self):
        engine = start_engine(mission_control=True)
        self.assertFalse(engine.restart_requested)

        status, payload = self.request(engine, "/api/restart", method="POST")
        self.assertEqual(status, 200)
        self.assertIn("restarting", payload["message"])

        self.assertTrue(self.wait_until(lambda: not engine.status()["running"]))
        self.assertTrue(self.wait_until(lambda: not engine.api.running))
        self.assertTrue(engine.stopped.is_set())
        self.assertTrue(engine.restart_requested)

    def test_restart_via_get_is_rejected(self):
        engine = start_engine(mission_control=True)
        try:
            status, payload = self.request(engine, "/api/restart", method="GET")
            self.assertEqual(status, 405)
            self.assertIn("error", payload)
            self.assertFalse(engine.restart_requested)
        finally:
            stop_engine(engine)


if __name__ == "__main__":
    unittest.main()
