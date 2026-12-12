"""media.cleanup (contract change 22) on the Engine: a device credential limited to it reaches
its provider's routes and nothing else - see docs/reference/ui-contract.md.

The provider here is a Satellite made for the test: the Engine knows the capability from the
shared vocabulary alone, and ships no provider of its own.
"""

from http.client import HTTPConnection
import json

from tests.test_addons import AddonsTestCase

MANIFEST = (
    'name = "{name}"\nversion = "1.0.0"\nauthor = "test"\ndescription = "test"\n\n'
    '[provides."media.cleanup"]\nversion = 1\n'
    'operations = {{ rules = "rules", report = "report", history = "history" }}\n')
API = ("from starcore.api.response import json_response\n\n\n"
       "def routes():\n"
       "    return {name: (lambda request: json_response({})) for name in ('rules', 'report', 'history', 'other')}\n")
PASSWORD = "a very good password"


class MediaCleanupCredentialTest(AddonsTestCase):
    def setUp(self):
        self.engine, _ = self._engine(server=True, official=[
            ("native", "tidy", "Tidy", {"satellite.toml": MANIFEST.format(name="Tidy"), "api.py": API}),
            ("native", "plain", "Plain", {"api.py": API})])
        if not self.engine.api.running:
            self.skipTest("Mission Control could not be started")
        self.session = self.engine.auth.bootstrap("admin", PASSWORD)

    def request(self, path, method="GET", payload=None, token=None):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=10)
        headers = {"Authorization": f"Bearer {token or self.session}"}
        body = None
        if payload is not None:
            body = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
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

    def device(self):
        status, payload = self.request("/api/auth/devices", "POST",
                                       {"capability": "media.cleanup", "device_name": "Phone"})
        self.assertEqual(status, 200, payload)
        return payload["token"]

    def test_the_provider_is_registered(self):
        provided = self.engine.registry.get("Tidy").manifest.provides.get("media.cleanup")
        self.assertEqual(provided, {"version": 1, "operations": {"rules": "rules", "report": "report",
                                                                 "history": "history"}})

    def test_a_device_credential_is_issued_for_media_cleanup(self):
        self.assertTrue(self.device())

    def test_it_reaches_the_capabilitys_routes_only(self):
        token = self.device()
        self.assertEqual(self.request("/api/satellites/Tidy/rules", token=token)[0], 200)
        self.assertEqual(self.request("/api/satellites/Tidy/report", "POST", {}, token=token)[0], 200)
        # what a session reaches, the credential does not: another route of the provider, the
        # catalog, another Satellite
        self.assertEqual(self.request("/api/satellites/Tidy/other")[0], 200)
        self.assertEqual(self.request("/api/satellites/Plain/rules")[0], 200)
        for path in ("/api/satellites/Tidy/other", "/api/catalog", "/api/satellites/Plain/rules"):
            self.assertEqual(self.request(path, token=token)[0], 403, path)
