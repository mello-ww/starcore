from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread, Timer
from urllib.parse import parse_qs, quote, unquote, urlparse
from hashlib import sha256
import hmac
import ipaddress
import itertools
import json
import secrets
import ssl
import sys
import time
import traceback

from . import payloads
from .response import RawBody, Request, Response
from .. import addon_packages, android_widgets, capabilities, ui_contract
from ..auth import AuthError, AuthStore, LoginThrottle, SESSION_COOKIE, SESSION_TTL_SECONDS
from ..cli import bridge
from ..core import SatelliteError
from ..engine_config import ConfigurationError

SATELLITE_PREFIX = "/api/satellites/"
AUTH_PREFIX = "/api/auth/"
# the only /api/auth/* endpoints reachable with no session at all - everything
# else under /api/auth/ (notably /api/auth/sessions and its /revoke) is just
# as protected as any other satellite route once an administrator exists
AUTH_OPEN_ENDPOINTS = {"/api/auth/status", "/api/auth/setup", "/api/auth/login", "/api/auth/logout"}
CATALOG_ENDPOINT = "/api/catalog"
REDISCOVER_ENDPOINT = "/api/catalog/rediscover"
# an add-on's zip, sent to be installed at the next start (StarCore.receive_package)
ADDONS_ENDPOINT = "/api/catalog/addons"
# said when a zip cannot be stored, with no path of the server in it
ADDONS_UNWRITABLE = "StarCore could not store the zip in its add-ons folder; check that its account can write there"
DEVICES_ENDPOINT = "/api/auth/devices"
# the phone's home screen widgets (engine/starcore/android_widgets.py)
ANDROID_WIDGETS_ENDPOINT = "/api/android-widgets"
WRITE_ENDPOINTS = ("/api/commands/execute", "/api/shutdown", "/api/restart", REDISCOVER_ENDPOINT, ADDONS_ENDPOINT,
                   "/api/auth/setup", "/api/auth/login", "/api/auth/logout", "/api/auth/sessions/revoke",
                   DEVICES_ENDPOINT)

# reserved below a satellite, so a satellite cannot claim any of these as a
# route name of its own - "assets" is the satellite's Mission Control files,
# the other three are the Core's generic lifecycle controls (see
# docs/satellites/README.md); every satellite gets them for free, so none of them
# can be shadowed
ASSETS_SEGMENT = "assets"
LIFECYCLE_ACTIONS = {"enable": True, "disable": False}
RELOAD_SEGMENT = "reload"
# the Satellite's declarative interface document (ui.json) - see docs/reference/ui-contract.md
UI_SEGMENT = "ui"

FILE_CHUNK = 64 * 1024
# how long a streamed (non-JSON) request body may go without a byte arriving
# before the server gives up on it
RAW_BODY_TIMEOUT = 60
# the most of a streamed request body the server still reads, and throws away, so that an
# answer given before the route read all of it reaches the client; past it the connection is
# closed at once and the client sees it reset
DRAIN_LIMIT = 4 * 1024 * 1024 * 1024

# headers a reverse proxy adds to say who it is forwarding for. A request from
# this machine that carries one of them came through a proxy (nginx sets both
# X-Real-IP and X-Forwarded-For - see deploy/nginx/starcore-panel.conf), so it
# is treated as the remote client it really is, never as a local one
FORWARDING_HEADERS = ("X-Real-IP", "X-Forwarded-For", "Forwarded")


def _is_loopback(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_loopback

# Largest JSON body read into memory. The sign-in endpoints answer anyone, so
# they get a small cap; every other endpoint has already required a session
# (or runs before the first account exists), and gets room for things like an
# imported M3U playlist. File uploads are not JSON and are streamed instead.
MAX_OPEN_JSON_BODY = 64 * 1024
MAX_JSON_BODY = 16 * 1024 * 1024
# a request refused before its body was read (no session, a device credential outside its
# routes): what is read and thrown away of that body so the refusal reaches the client, and
# for how long in all - small on purpose, the sender is not signed in
REFUSED_BODY_LIMIT = 1024 * 1024
REFUSED_BODY_SECONDS = 5

CONTENT_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
}


def _etag(payload) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return f'"{sha256(canonical.encode("utf-8")).hexdigest()[:16]}"'


def _content_disposition(filename: str) -> str:
    """A Content-Disposition: attachment header for an arbitrary filename.

    filename= carries an ASCII-safe fallback (anything else replaced with
    '_') and filename*= carries the exact name percent-encoded per RFC 5987,
    so a non-ASCII name (e.g. accented characters) still downloads correctly
    in the browsers that use it, while older clients fall back cleanly.
    """
    ascii_fallback = filename.encode("ascii", "replace").decode("ascii").replace('"', "_")
    encoded = quote(filename, safe="")
    return f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{encoded}'


# a Satellite's file opened in a browser tab is a document on Mission Control's own origin: one
# that can run script (HTML, SVG, XML) is sandboxed, so it can show but never act with the
# session. The media type is never sniffed, so nothing else turns into one.
ACTIVE_DOCUMENT_TYPES = {"text/html", "application/xhtml+xml", "image/svg+xml", "text/xml", "application/xml"}


def _is_active_document(content_type: str) -> bool:
    media_type = (content_type or "").split(";")[0].strip().lower()
    return media_type in ACTIVE_DOCUMENT_TYPES or media_type.endswith("+xml")


class ApiServer:
    def __init__(self, engine, host: str, port: int, web_root: Path,
                 https_enabled: bool = False, https_cert: Path = None, https_key: Path = None):
        self.engine = engine
        self.host = host
        self.port = port
        self.web_root = web_root
        self.https_enabled = https_enabled
        self.https_cert = https_cert
        self.https_key = https_key
        self._server = None
        self._thread = None

    @property
    def running(self) -> bool:
        return self._server is not None

    @property
    def url(self) -> str:
        scheme = "https" if self.https_enabled else "http"
        return f"{scheme}://{self.host}:{self.port}"

    def start(self) -> bool:
        if self.https_enabled:
            ssl_context = self._build_ssl_context()
            if ssl_context is None:
                return False  # a warning explaining why was already printed

        try:
            server = ThreadingHTTPServer((self.host, self.port), RequestHandler)
        except (OSError, TypeError, ValueError) as error:
            print(f"[WARNING]: Mission Control could not start on {self.host}:{self.port} ({error}).")
            return False

        if self.https_enabled:
            try:
                server.socket = ssl_context.wrap_socket(server.socket, server_side=True)
            except ssl.SSLError as error:
                print(f"[WARNING]: Mission Control could not start HTTPS on {self.host}:{self.port} "
                      f"({error}). Check that https_cert and https_key are a matching certificate/key pair.")
                server.server_close()
                return False

        server.daemon_threads = True
        server.engine = self.engine
        server.web_root = self.web_root
        server.https_enabled = self.https_enabled
        server.login_throttle = LoginThrottle()
        # guesses at the first-run setup code (see RequestHandler._handle_auth_setup)
        server.setup_throttle = LoginThrottle()

        self.port = server.server_address[1]
        self._server = server
        self._thread = Thread(target=server.serve_forever, name="starcore-api", daemon=True)
        self._thread.start()
        return True

    def stop(self):
        if self._server is None:
            return

        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)
        self._server = None
        self._thread = None

    def _build_ssl_context(self):
        """Loads https_cert/https_key into an SSLContext, or returns None (after
        printing exactly why) if HTTPS was requested but can't actually be
        served - startup fails closed rather than silently falling back to
        plain HTTP, since that would be a false sense of security.
        """
        if self.https_cert is None or self.https_key is None:
            print("[WARNING]: https_enabled is true but https_cert and/or https_key is not configured. "
                  "Mission Control was not started. See docs/guide/deployment.md for HTTPS setup.")
            return None

        if not self.https_cert.is_file():
            print(f"[WARNING]: HTTPS certificate file not found: {self.https_cert}. Mission Control was not started.")
            return None

        if not self.https_key.is_file():
            print(f"[WARNING]: HTTPS private key file not found: {self.https_key}. Mission Control was not started.")
            return None

        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        try:
            context.load_cert_chain(certfile=str(self.https_cert), keyfile=str(self.https_key))
        except ssl.SSLError as error:
            print(f"[WARNING]: HTTPS certificate/key could not be loaded ({error}). Mission Control was not started.")
            return None

        return context


class RequestHandler(BaseHTTPRequestHandler):
    server_version = "StarCore"
    _responded = False
    _session_token = ""  # set by _authorized() for this request, so
                          # _handle_satellite() can hand it to a Satellite's
                          # Request without recomputing or re-validating it

    def do_GET(self):
        path = urlparse(self.path).path

        try:
            if not self._authorized(path):
                return
            if path in WRITE_ENDPOINTS:
                self._send_json({"error": f"{path} requires POST"}, status=405)
            elif path == "/api/auth/status":
                self._handle_auth_status()
            elif path == "/api/auth/sessions":
                self._handle_auth_sessions()
            elif path.startswith("/api/"):
                self._handle_api(path)
            else:
                self._handle_frontend(path)
        except Exception:
            self._internal_error()

    def do_POST(self):
        path = urlparse(self.path).path

        try:
            if path == bridge.ENDPOINT:
                # the one-shot CLI's own channel - its per-run token, never a session
                self._handle_cli()
                return
            if not self._authorized(path):
                return
            if path == "/api/auth/setup":
                self._handle_auth_setup()
            elif path == "/api/auth/login":
                self._handle_auth_login()
            elif path == "/api/auth/logout":
                self._handle_auth_logout()
            elif path == "/api/auth/sessions/revoke":
                self._handle_auth_revoke_session()
            elif path == DEVICES_ENDPOINT:
                self._handle_auth_create_device()
            elif path == "/api/commands/execute":
                self._handle_execute()
            elif path == "/api/shutdown":
                self._handle_shutdown()
            elif path == "/api/restart":
                self._handle_restart()
            elif path == "/api/configuration":
                self._handle_configuration_update()
            elif path == REDISCOVER_ENDPOINT:
                self._send_json(self.server.engine.rediscover())
            elif path == ADDONS_ENDPOINT:
                self._handle_addon_upload()
            elif path.startswith(SATELLITE_PREFIX):
                self._handle_satellite(path, "POST")
            else:
                self._method_not_allowed()
        except Exception:
            self._internal_error()

    def _authorized(self, path: str) -> bool:
        """True if this request may proceed without further checks.

        Every /api/ path (other than the always-open auth endpoints in
        AUTH_OPEN_ENDPOINTS - status/setup/login/logout) needs a valid
        session once an administrator account exists. Before that - a fresh,
        not-yet-configured install - the API is open only to a client on
        this very machine that isn't coming through a reverse proxy
        (_direct_local), the way development and the one-shot CLI use it.
        Anyone else - the LAN, or the internet through a proxy, which
        connects from 127.0.0.1 too - gets 401 until the administrator
        exists, and can only reach the setup screen, which then asks for the
        one-time setup code StarCore printed at startup. Sends the 401 itself
        on failure, so callers only need to check the return value and return.

        A device credential (see AuthStore.create_device) passes only for the
        routes of its capability's provider that the capability's operations
        name, and gets 403 anywhere else.
        """
        if not path.startswith("/api/") or path in AUTH_OPEN_ENDPOINTS:
            return True

        engine = self.server.engine
        if not engine.auth.is_bootstrapped:
            if self._direct_local():
                return True
            self._discard_refused_body()
            self._send_json({"error": "StarCore has no administrator account yet - create it first.",
                             "setup_required": True}, status=401)
            return False

        token = AuthStore.token_from_request(self.headers.get("Cookie", ""), self.headers.get("Authorization", ""))
        if engine.auth.validate_session(token):
            self._session_token = token
            return True

        device = engine.auth.device_credential(token)
        if device is not None:
            if self._device_may_reach(path, device["capability"]):
                self._session_token = token
                return True
            self._discard_refused_body()
            self._send_json({"error": "this device credential reaches only its own capability's routes"},
                            status=403)
            return False

        self._discard_refused_body()
        self._send_json({"error": "authentication required"}, status=401)
        return False

    def _discard_refused_body(self):
        """A request refused before its body was read leaves that body unread, and closing a
        connection on bytes nobody read resets it: the client, a browser, the app or a reverse
        proxy, loses the refusal with it (a sign-in that ended shows as a network error). A body
        of at most REFUSED_BODY_LIMIT is read and thrown away first, for REFUSED_BODY_SECONDS at
        most in all; a larger one, one that stalls and one its client has not started (it waits
        for `100 Continue`) are left, as before."""
        try:
            remaining = int(self.headers.get("Content-Length", 0) or 0)
        except ValueError:
            return
        if remaining <= 0 or remaining > REFUSED_BODY_LIMIT:
            return
        if self.headers.get("Expect", "").strip().lower() == "100-continue":
            return
        deadline = time.monotonic() + REFUSED_BODY_SECONDS
        self.connection.settimeout(REFUSED_BODY_SECONDS)
        try:
            while remaining and time.monotonic() < deadline:
                chunk = self.rfile.read1(min(FILE_CHUNK, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
        except OSError:
            pass  # it stalled or left: nothing more to read, the answer is sent all the same
        finally:
            self.connection.settimeout(None)

    def _device_may_reach(self, path: str, capability: str) -> bool:
        """Whether a device credential limited to `capability` may make this request: only a
        capability the vocabulary allows device credentials for, only its enabled provider, and
        only the routes its operations name (a route and what is below it)."""
        if capability == android_widgets.DEVICE_KIND:
            return self._widget_device_may_reach(path)
        known = ui_contract.SATELLITE_CAPABILITIES.get(capability)
        if not known or not known["device_credentials"] or not path.startswith(SATELLITE_PREFIX):
            return False
        satellite, entry = capabilities.provider(self.server.engine, capability)
        if satellite is None:
            return False
        segments = [unquote(segment) for segment in path[len(SATELLITE_PREFIX):].split("/") if segment]
        if not segments or self.server.engine.registry.get(segments[0]) is not satellite:
            return False
        rest = segments[1:]
        for route in entry["operations"].values():
            parts = route.split("/")
            if rest[:len(parts)] == parts:
                return True
        return False

    def _widget_device_may_reach(self, path: str) -> bool:
        """A device credential for the home screen widgets reads, with GET only, their endpoint
        and the route each declared widget names as its source - its path and exactly its query -
        of an enabled Satellite, checked against the declarations of this moment. Nothing else."""
        if self.command != "GET":
            return False
        if path == ANDROID_WIDGETS_ENDPOINT:
            return True
        if not path.startswith(SATELLITE_PREFIX):
            return False
        segments = [unquote(segment) for segment in path[len(SATELLITE_PREFIX):].split("/") if segment]
        if len(segments) < 2:
            return False
        # what the Core itself answers below a Satellite is no route of the Satellite's: a
        # binding in a declared route never stands for one of these
        if segments[1] in (ASSETS_SEGMENT, UI_SEGMENT, RELOAD_SEGMENT, *LIFECYCLE_ACTIONS):
            return False
        satellite = self.server.engine.registry.get(segments[0])
        if satellite is None or not bool(satellite.config.get("enabled", True)):
            return False
        query = urlparse(self.path).query
        return any(android_widgets.request_matches(route, segments[1:], query)
                   for route in android_widgets.source_routes(satellite.android_widgets))

    def _proxied(self) -> bool:
        """True if this request reached StarCore through a reverse proxy
        on this machine (it connects from loopback, and says whom it is
        forwarding for)."""
        return _is_loopback(self.client_address[0]) and any(
            self.headers.get(name) for name in FORWARDING_HEADERS)

    def _direct_local(self) -> bool:
        """True only for a client on this machine talking to StarCore
        directly - a browser on the server itself, the CLI, a test."""
        return _is_loopback(self.client_address[0]) and not self._proxied()

    def _client_address(self) -> str:
        """The address sign-in throttling is keyed on: the real client's,
        even behind a reverse proxy, so one client's failed guesses never
        lock everyone else out. Forwarding headers are only believed from a
        proxy on this machine - anyone else could simply make them up.
        X-Real-IP is what nginx sets from the connection it accepted; the
        last X-Forwarded-For entry is the one the nearest proxy appended."""
        peer = self.client_address[0]
        if not _is_loopback(peer):
            return peer
        real = self.headers.get("X-Real-IP", "").strip()
        if real:
            return real
        forwarded = self.headers.get("X-Forwarded-For", "").split(",")[-1].strip()
        return forwarded or peer

    def do_PUT(self):
        self._method_not_allowed()

    def do_PATCH(self):
        self._method_not_allowed()

    def do_DELETE(self):
        self._method_not_allowed()

    def _internal_error(self):
        """An unexpected failure: the trace goes to the server's own output, the client gets
        a fixed message - an exception's text can name paths, settings or data."""
        # a client that left while its answer was being sent (a phone that lost its signal, a
        # tab that was closed) is not a fault: nothing to report, and nobody to answer
        if self._responded and isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
            return
        method = self.command or "?"
        path = urlparse(self.path or "").path
        print(f"[ERROR]: {method} {path} failed unexpectedly:", file=sys.stderr)
        traceback.print_exc(file=sys.stderr)
        if not self._responded:
            self._send_json({"error": "internal error"}, status=500)

    def log_message(self, format, *args):
        # the CLI can share this process, so requests are not logged into its output
        pass

    def _handle_api(self, path: str):
        engine = self.server.engine

        if path == "/api/status":
            self._send_json(engine.status())
        elif path == "/api/satellites":
            self._send_json(payloads.describe_satellite_list(engine))
        elif path == ANDROID_WIDGETS_ENDPOINT:
            self._send_json(payloads.describe_android_widgets(engine))
        elif path == CATALOG_ENDPOINT:
            payload = payloads.describe_catalog(engine)
            self._send_revalidatable_json(payload, _etag(payload))
        elif path.startswith(SATELLITE_PREFIX):
            self._handle_satellite(path, "GET")
        elif path == "/api/commands":
            self._send_json({"commands": payloads.describe_commands(engine)})
        elif path == "/api/configuration":
            self._send_json(payloads.describe_configuration(engine))
        else:
            self._send_json({"error": f"unknown endpoint '{path}'"}, status=404)

    def _handle_satellite(self, path: str, method: str):
        engine = self.server.engine
        segments = [unquote(segment) for segment in path[len(SATELLITE_PREFIX):].split("/") if segment]
        name = segments[0] if segments else ""
        satellite = engine.registry.get(name) if name else None

        if satellite is None:
            self._send_json({"error": f"unknown satellite '{name}'"}, status=404)
            return

        if len(segments) == 1:
            if method == "GET":
                self._send_json(payloads.describe_satellite(engine, satellite))
            else:
                self._method_not_allowed()
            return

        if segments[1] == ASSETS_SEGMENT:
            if method == "GET":
                self._handle_asset(satellite, segments[2:])
            else:
                self._method_not_allowed()
            return

        if segments[1] == UI_SEGMENT and len(segments) == 2:
            if method == "GET":
                self._handle_ui_document(satellite)
            else:
                self._method_not_allowed()
            return

        if segments[1] in LIFECYCLE_ACTIONS or segments[1] == RELOAD_SEGMENT:
            if method == "POST":
                self._handle_satellite_action(engine, satellite, segments[1])
            else:
                self._method_not_allowed()
            return

        handler = satellite.routes.get(segments[1])
        if handler is None:
            self._send_json({"error": f"unknown endpoint '{path}'"}, status=404)
            return

        body = None
        raw = None
        if method == "POST":
            content_type = self.headers.get("Content-Type", "")
            # JSON (the default for every existing route) is parsed up front,
            # same as always; anything else - a file upload, in practice -
            # is handed to the satellite as a RawBody it reads in chunks,
            # rather than buffered whole into a dict that can never be huge
            if not content_type or content_type.startswith("application/json"):
                body = self._read_json_body()
                if body is None:
                    return  # a clean error response was already sent
            else:
                length = self._content_length()
                if length is None:
                    return  # a clean error response was already sent
                # a client that goes silent mid-body (its network dropped) would
                # otherwise hold this thread, and whatever the handler reserved
                # for the upload, until the half-open connection dies on its own
                self.connection.settimeout(RAW_BODY_TIMEOUT)
                raw = RawBody(self.rfile, length)

        try:
            self._run_satellite_route(engine, satellite, segments, path, method, handler, body, raw)
        finally:
            if raw is not None:
                self.connection.settimeout(None)
                if not raw.finished:
                    # what is left of the body would be read as the next request
                    self.close_connection = True

    def _run_satellite_route(self, engine, satellite, segments, path, method, handler, body, raw):
        query = {key: values[-1] for key, values in parse_qs(urlparse(self.path).query).items()}
        request = Request(engine, satellite, method, tuple(segments[2:]), query, body, raw, token=self._session_token)

        # a satellite handles its own resources, so its failures are isolated the
        # same way its state provider's are, and never reach the client as a trace
        try:
            response = handler(request)
        except Exception as error:
            print(f"[WARNING]: route '{segments[1]}' of satellite '{satellite.manifest.name}' failed: {error}")
            response = Response(status=500, payload={"error": "the satellite could not handle this request"})
        else:
            if not isinstance(response, Response):
                print(f"[WARNING]: route '{segments[1]}' of satellite '{satellite.manifest.name}' returned no response.")
                response = Response(status=500, payload={"error": "the satellite returned an invalid response"})

        if raw is not None:
            self._drain_unread(raw)
        self._send_response(response)

    def _handle_addon_upload(self):
        """POST /api/catalog/addons: an add-on's zip as the raw body, streamed to the add-ons'
        staging folder, checked at once and left waiting in addons/ for the next start
        (StarCore.receive_package). Whatever is refused or cut short is removed."""
        engine = self.server.engine
        length = self._content_length()
        if length is None:
            return  # a clean error response was already sent
        raw = RawBody(self.rfile, length)
        # a client that goes silent mid-body would otherwise hold this thread, while the body is
        # stored and while what is left of it is drained before an early answer
        self.connection.settimeout(RAW_BODY_TIMEOUT)
        upload = None
        try:
            # an administrator's session only: before the first account exists the API lets a
            # local client through, and a zip is code that would run at the next start
            token = AuthStore.token_from_request(self.headers.get("Cookie", ""), self.headers.get("Authorization", ""))
            if not engine.auth.validate_session(token):
                self._drain_unread(raw)
                self._send_json({"error": "sign in to install an add-on"}, status=401)
                return
            if length > addon_packages.MAX_UPLOAD:
                self._drain_unread(raw)
                self._send_json({"error": f"the zip is larger than {addon_packages.MAX_UPLOAD // (1024 * 1024)} MB"},
                                status=413)
                return

            staging = engine.addons_path / ".staging"
            upload = staging / f"upload-{secrets.token_hex(8)}.zip"
            try:
                staging.mkdir(parents=True, exist_ok=True)
                with open(upload, "wb") as file:
                    while chunk := raw.read(FILE_CHUNK):
                        file.write(chunk)
            except OSError:
                self._drain_unread(raw)
                self._send_json({"error": ADDONS_UNWRITABLE}, status=500)
                return
            if not raw.finished:
                self.close_connection = True
                upload = self._discard_upload(upload)
                try:
                    self._send_json({"error": "the zip did not arrive whole"}, status=400)
                except OSError:
                    pass  # the client that stopped sending is most often gone
                return
            try:
                answer, status = engine.receive_package(upload), 200
            except addon_packages.PackageConflict as error:
                answer, status = {"error": str(error)}, 409
            except addon_packages.PackageError as error:
                answer, status = {"error": str(error)}, 400
            except OSError:
                answer, status = {"error": ADDONS_UNWRITABLE}, 500
            # the zip sent is gone before the answer leaves: what the client reads is already true
            upload = self._discard_upload(upload)
            self._send_json(answer, status=status)
        finally:
            self.connection.settimeout(None)
            if upload is not None:
                self._discard_upload(upload)

    @staticmethod
    def _discard_upload(upload):
        """Removes what was stored of a sent zip; returns None, for the variable that held it."""
        try:
            upload.unlink(missing_ok=True)
        except OSError:
            pass
        return None

    def _drain_unread(self, raw: RawBody):
        """A route that answers before it has read the whole body (a conflict, a refusal, a write
        that failed) leaves the client still sending it. Closing the connection on bytes nobody
        read resets it, and the client, a browser, the app or a reverse proxy, loses the answer
        with it: what is left is read and thrown away first, so the answer comes once the client
        has sent what it announced. A client that waits for `100 Continue` before it sends
        anything is answered at once instead: it sends no body after a final answer."""
        expects = self.headers.get("Expect", "").strip().lower() == "100-continue"
        if expects and raw.untouched:
            return
        raw.drain(DRAIN_LIMIT)

    # generic satellite lifecycle controls - enable, disable and reload work
    # the same way for every satellite, native or link, so unlike the routes a
    # satellite declares in its own api.py, these are handled directly by the
    # Core and never reach a satellite's code (see StarCore.set_satellite_enabled
    # / .reload_satellite, which do the actual work and are what a satellite's
    # own start()/stop() hooks and manifest reload run through)
    def _handle_satellite_action(self, engine, satellite, action: str):
        name = satellite.manifest.name
        try:
            if action == RELOAD_SEGMENT:
                result = engine.reload_satellite(name)
            else:
                result = engine.set_satellite_enabled(name, LIFECYCLE_ACTIONS[action])
        except SatelliteError as error:
            self._send_json({"error": str(error)}, status=404)
            return

        payload = {
            "satellite": payloads.describe_satellite(engine, result["satellite"]),
            "error": result["error"],
        }
        # a hook that raised is caught and reported, never left to crash the
        # request - but it's still a real failure, the same way an exception
        # escaping a run command is reported as a 500 by /api/commands/execute
        self._send_json(payload, status=500 if result["error"] else 200)

    def _handle_ui_document(self, satellite):
        """GET /api/satellites/<name>/ui - its validated ui.json. The ETag is
        the document's revision (also in the Satellite's entry), so a client
        holding the current one gets a bodiless 304."""
        definition = satellite.ui
        if definition is None:
            self._send_json({"error": f"satellite '{satellite.manifest.name}' has no UI document"}, status=404)
            return
        if definition.error:
            self._send_json({"error": definition.error}, status=422)
            return
        payload = {"satellite": satellite.manifest.name, "revision": definition.revision,
                   "document": definition.document}
        self._send_revalidatable_json(payload, f'"{definition.revision}"')

    def _handle_asset(self, satellite, segments: list):
        root = satellite.assets_path.resolve()
        if not root.is_dir() or not segments:
            self._send_json({"error": "the satellite provides no Mission Control assets"}, status=404)
            return

        target = (root / "/".join(segments)).resolve()
        if not target.is_relative_to(root):
            self._send_text("Forbidden.", status=403)
            return

        if not target.is_file():
            self._send_text(f"Not found: {'/'.join(segments)}", status=404)
            return

        self._send_revalidatable(target.read_bytes(), CONTENT_TYPES.get(target.suffix, "application/octet-stream"))

    def _handle_execute(self):
        body = self._read_json_body()
        if body is None:
            return  # a clean error response was already sent

        command = body.get("command") if isinstance(body, dict) else None
        if not isinstance(command, str) or not command.strip():
            self._send_json({"error": "'command' must be a non-empty string"}, status=400)
            return

        result = payloads.execute(self.server.engine, command, token=self._session_token)
        # a command that failed on its own terms (unknown name, printed
        # "[ERROR]: ...") is still a normal 200 - only an exception that
        # escaped the command function itself counts as a server error
        self._send_json(result, status=500 if result["error"] else 200)

    def _handle_cli(self):
        engine = self.server.engine
        # checked before the body is read, so a caller without the token
        # never gets anything parsed or run
        # a request a proxy forwarded is never "this machine", whatever its token
        if self._proxied() or not bridge.accepts(engine, self.headers.get(bridge.HEADER, ""), self.client_address[0]):
            self.close_connection = True
            self._send_json({"error": "not available"}, status=403)
            return
        body = self._read_json_body()
        if body is None:
            return  # a clean error response was already sent
        status, payload = bridge.handle(engine, body)
        self._send_json(payload, status=status)

    def _handle_configuration_update(self):
        body = self._read_json_body()
        if body is None:
            return  # a clean error response was already sent

        if not isinstance(body, dict):
            self._send_json({"error": "request body must be a JSON object"}, status=400)
            return

        section, key, value = body.get("section"), body.get("key"), body.get("value")
        if not isinstance(section, str) or not isinstance(key, str):
            self._send_json({"error": "'section' and 'key' must be strings"}, status=400)
            return

        try:
            self.server.engine.config.set(section, key, value)
        except ConfigurationError as error:
            self._send_json({"error": str(error)}, status=400)
            return

        self._send_json(payloads.describe_configuration(self.server.engine))

    def _session_cookie(self, token: str, max_age: int = SESSION_TTL_SECONDS) -> str:
        parts = [f"{SESSION_COOKIE}={token}", "Path=/", "HttpOnly", "SameSite=Lax", f"Max-Age={max_age}"]
        if self._over_https():
            parts.append("Secure")
        return "; ".join(parts)

    def _over_https(self) -> bool:
        """True when the client reached StarCore over HTTPS: the Engine serves it itself, or a
        reverse proxy on this machine says it accepted the request that way (X-Forwarded-Proto,
        its nearest entry). Like the other forwarding headers it is believed only from this
        machine: anyone else could make it up."""
        if getattr(self.server, "https_enabled", False):
            return True
        scheme = self.headers.get("X-Forwarded-Proto", "").split(",")[-1].strip().lower()
        return self._proxied() and scheme == "https"

    def _handle_auth_status(self):
        engine = self.server.engine
        token = AuthStore.token_from_request(self.headers.get("Cookie", ""), self.headers.get("Authorization", ""))
        authenticated = engine.auth.validate_session(token)
        payload = {"bootstrapped": engine.auth.is_bootstrapped, "authenticated": authenticated}
        if not engine.auth.is_bootstrapped:
            # the setup screen asks for the one-time code only when it's needed
            payload["setup_code_required"] = not self._direct_local()
        if authenticated:
            # only ever the caller's own account, so a greeting can use it
            payload["username"] = engine.auth.session_username(token)
        self._send_json(payload)

    def _handle_auth_setup(self):
        engine = self.server.engine
        body = self._read_json_body()
        if body is None:
            return  # a clean error response was already sent

        if not isinstance(body, dict):
            body = {}
        if engine.auth.is_bootstrapped:
            self._send_json({"error": "StarCore already has an administrator account"}, status=409)
            return

        # Anyone who can reach a fresh install could otherwise claim it, so a
        # client that isn't on this machine directly (the LAN, or the internet
        # through a reverse proxy) must also prove it can read StarCore's own
        # startup output: the one-time code printed there (see
        # StarCore.start). Guesses are throttled per client like sign-ins.
        if not self._direct_local():
            throttle = self.server.setup_throttle
            client = self._client_address()
            wait = throttle.begin(client)
            if wait:
                self._send_json({"error": f"Too many attempts. Try again in {wait} seconds.",
                                 "retry_after": wait}, status=429, headers={"Retry-After": str(wait)})
                return
            expected = getattr(engine, "setup_code", None)
            given = "".join(ch for ch in str(body.get("setup_code", "")).upper() if ch.isalnum())
            if not expected or not hmac.compare_digest(given, expected.replace("-", "")):
                self._send_json({"error": "That setup code is not correct. StarCore prints it in its "
                                          "startup output (journalctl -u starcore on a Linux server).",
                                 "setup_code_required": True}, status=403)
                return
            throttle.succeeded(client)

        username = str(body.get("username", ""))
        password = str(body.get("password", ""))
        try:
            token = engine.auth.bootstrap(username, password)
        except AuthError as error:
            self._send_json({"error": str(error)}, status=409)
            return
        engine.setup_code = None

        self._send_json({"message": "Administrator account created."},
                         headers={"Set-Cookie": self._session_cookie(token)})

    def _handle_auth_login(self):
        engine = self.server.engine
        body = self._read_json_body()
        if body is None:
            return  # a clean error response was already sent

        throttle = self.server.login_throttle
        client = self._client_address()
        wait = throttle.begin(client)
        if wait:
            self._send_json({"error": f"Too many sign-in attempts. Try again in {wait} seconds.",
                             "retry_after": wait}, status=429, headers={"Retry-After": str(wait)})
            return

        username = str(body.get("username", "")) if isinstance(body, dict) else ""
        password = str(body.get("password", "")) if isinstance(body, dict) else ""
        # "kind"/"device_name" are optional labels a non-browser caller (a
        # future mobile client, chiefly) can send to identify itself in the
        # "your devices" list below - see AuthStore.create_session(). A
        # browser never sends either, and simply gets a "web" session exactly
        # as before; this is additive, not a second login mechanism.
        kind = str(body.get("kind", "web")) if isinstance(body, dict) else "web"
        device_name = body.get("device_name") if isinstance(body, dict) else None
        try:
            token = engine.auth.login(username, password, kind=kind, device_name=device_name)
        except AuthError as error:
            self._send_json({"error": str(error)}, status=401)
            return
        throttle.succeeded(client)

        # A browser gets the token exactly as before - only via the
        # Set-Cookie header, never in the body it can hand to page script.
        # A "mobile" login also gets it back in the JSON body: native HTTP
        # stacks (OkHttp on Android, NSURLSession on iOS) do not expose
        # Set-Cookie to application code the way a browser's fetch() does,
        # so a mobile client has no other reliable way to read the token it
        # was just issued - see docs/reference/api.md, "Authentication", and
        # mobile/src/api/auth.ts. This is additive and opt-in per `kind`;
        # a web login's response body is completely unchanged.
        payload = {"message": "Logged in."}
        if kind == "mobile":
            payload["token"] = token
        self._send_json(payload, headers={"Set-Cookie": self._session_cookie(token)})

    def _handle_auth_logout(self):
        engine = self.server.engine
        token = AuthStore.token_from_request(self.headers.get("Cookie", ""), self.headers.get("Authorization", ""))
        engine.auth.logout(token)
        self._send_json({"message": "Logged out."}, headers={"Set-Cookie": self._session_cookie("", max_age=0)})

    def _handle_auth_sessions(self):
        engine = self.server.engine
        token = AuthStore.token_from_request(self.headers.get("Cookie", ""), self.headers.get("Authorization", ""))
        self._send_json({"sessions": engine.auth.list_sessions(current_token=token)})

    def _handle_auth_revoke_session(self):
        engine = self.server.engine
        body = self._read_json_body()
        if body is None:
            return  # a clean error response was already sent

        session_id = body.get("session_id") if isinstance(body, dict) else None
        if not isinstance(session_id, str) or not session_id:
            self._send_json({"error": "'session_id' must be a non-empty string"}, status=400)
            return

        found = engine.auth.revoke_session(session_id)
        if not found:
            self._send_json({"error": f"no session '{session_id}'"}, status=404)
            return

        self._send_json({"revoked": session_id})

    def _handle_auth_create_device(self):
        """POST /api/auth/devices {capability, device_name} -> a device credential limited to
        that capability: {token, session_id, kind: "device", device_name, capability, created,
        expires: null, provider, operations}. The token is in this answer only. Only a signed-in
        session may ask (never a device credential), and only for a capability the vocabulary
        allows one for, with a provider on this server."""
        engine = self.server.engine
        body = self._read_json_body()
        if body is None:
            return  # a clean error response was already sent

        token = AuthStore.token_from_request(self.headers.get("Cookie", ""), self.headers.get("Authorization", ""))
        if not engine.auth.validate_session(token):
            self._send_json({"error": "sign in to add a device"}, status=401)
            return
        body = body if isinstance(body, dict) else {}
        capability = body.get("capability")
        if capability == android_widgets.DEVICE_KIND:
            # the phone's home screen widgets: no provider, only what device_may_reach allows
            try:
                device_token, device = engine.auth.create_device(engine.auth.session_username(token), capability,
                                                                 body.get("device_name"))
            except AuthError as error:
                self._send_json({"error": str(error)}, status=409)
                return
            self._send_json({**device, "token": device_token})
            return
        known = ui_contract.SATELLITE_CAPABILITIES.get(capability) if isinstance(capability, str) else None
        if not known or not known["device_credentials"]:
            self._send_json({"error": "no device credential can be issued for this capability"}, status=400)
            return
        satellite, entry = capabilities.provider(engine, capability)
        if satellite is None:
            self._send_json({"error": f"nothing provides {capability} on this server"}, status=404)
            return
        try:
            device_token, device = engine.auth.create_device(engine.auth.session_username(token), capability,
                                                             body.get("device_name"))
        except AuthError as error:
            self._send_json({"error": str(error)}, status=409)
            return
        self._send_json({**device, "token": device_token, "provider": satellite.manifest.name,
                         "operations": dict(entry["operations"])})

    def _handle_shutdown(self):
        engine = self.server.engine
        self._send_json({"message": "StarCore is shutting down."})
        # stop the Core shortly after the response is flushed, instead of
        # inline: engine.stop() tears down this very server, and doing that
        # before the response is written back would race the client's request
        Timer(0.2, engine.stop).start()

    def _handle_restart(self):
        engine = self.server.engine
        self._send_json({"message": "StarCore is restarting."})
        # same race-avoidance as _handle_shutdown - request_restart() ends up
        # calling engine.stop(), which tears down this very server
        Timer(0.2, engine.request_restart).start()

    def _handle_frontend(self, path: str):
        root = Path(self.server.web_root).resolve()
        if not root.is_dir():
            self._send_text(f"Mission Control is not available: {self.server.web_root} not found.", status=404)
            return

        target = (root / (path.lstrip("/") or "index.html")).resolve()
        if not target.is_relative_to(root):
            self._send_text("Forbidden.", status=403)
            return

        if not target.is_file():
            self._send_text(f"Not found: {path}", status=404)
            return

        content_type = CONTENT_TYPES.get(target.suffix, "application/octet-stream")
        self._send_revalidatable(target.read_bytes(), content_type)

    def _content_length(self):
        """The request's Content-Length (0 when absent), or None after sending
        a 400 for a value that is not a number or is negative."""
        try:
            length = int(self.headers.get("Content-Length", 0) or 0)
        except ValueError:
            length = -1
        if length < 0:
            self.close_connection = True
            self._send_json({"error": "invalid Content-Length"}, status=400)
            return None
        return length

    def _read_json_body(self):
        length = self._content_length()
        if length is None:
            return None

        path = urlparse(self.path).path
        limit = MAX_OPEN_JSON_BODY if path in AUTH_OPEN_ENDPOINTS or path == bridge.ENDPOINT else MAX_JSON_BODY
        if length > limit:
            # checked before reading, so an oversized body never reaches
            # memory; the unread bytes mean this connection can't be reused
            self.close_connection = True
            self._send_json({"error": f"request body is too large (limit {limit} bytes)"}, status=413)
            return None

        raw = self.rfile.read(length) if length else b""

        if not raw:
            return {}

        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            self._send_json({"error": "request body must be valid JSON"}, status=400)
            return None

    def _method_not_allowed(self):
        self._send_json({"error": "the StarCore API is read-only"}, status=405)

    def _send_response(self, response: Response):
        if response.stream is not None:
            self._send_stream(response)
            return

        if response.path is None:
            self._send_json(response.payload, status=response.status)
            return

        try:
            self._send_file(Path(response.path), response.content_type, response.cache, response.download_name)
        except OSError as error:
            print(f"[WARNING]: {response.path} could not be read ({error}).")
            if not self._responded:
                self._send_json({"error": "the requested file is not available"}, status=404)

    def _send_stream(self, response: Response):
        source = response.stream
        try:
            self._send_ranged(source.size, source.read_range, response.content_type, response.cache,
                              response.download_name)
        except Exception as error:
            # the source names no file and carries no content in its message
            print(f"[WARNING]: a streamed response failed ({type(error).__name__}).")
            if not self._responded:
                self._send_json({"error": "the requested file could not be read"}, status=500)
            else:
                self.close_connection = True  # never pretend the rest arrived
        finally:
            try:
                source.close()
            except Exception:
                pass

    # files are streamed rather than read into memory, and a Range request is
    # answered with the part that was asked for, so a browser can seek in a large
    # file a satellite serves without downloading all of it
    def _send_file(self, path: Path, content_type: str, cache: str = None, download_name: str = None):
        def read_range(start, end):
            with open(path, "rb") as file:
                file.seek(start)
                remaining = end - start + 1
                while remaining > 0:
                    chunk = file.read(min(FILE_CHUNK, remaining))
                    if not chunk:
                        break
                    yield chunk
                    remaining -= len(chunk)

        self._send_ranged(path.stat().st_size, read_range, content_type, cache, download_name)

    def _send_ranged(self, size: int, read_range, content_type: str, cache: str = None, download_name: str = None):
        requested = self._requested_range(size)
        if requested is None:
            # RFC 9110: a range that starts beyond the end can't be satisfied, and the
            # client is told the real size so it can ask again
            self._responded = True
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            return
        start, end = requested
        length = end - start + 1 if size else 0
        chunks = iter(read_range(start, end)) if size else iter(())
        # the first chunk is produced before any header goes out, so a source
        # that fails straight away still gets a proper error status
        first = next(chunks, b"")

        self._responded = True
        self.send_response(206 if length != size else 200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("X-Content-Type-Options", "nosniff")
        if _is_active_document(content_type):
            self.send_header("Content-Security-Policy", "sandbox")
        self.send_header("Cache-Control", cache or "no-store")
        if length != size:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if download_name:
            self.send_header("Content-Disposition", _content_disposition(download_name))
        self.end_headers()

        sent = 0
        for chunk in itertools.chain((first,), chunks):
            chunk = chunk[:length - sent]
            if chunk:
                self.wfile.write(chunk)
                sent += len(chunk)
            if sent >= length:
                break
        if sent < length:
            self.close_connection = True  # the source ended early

    def _requested_range(self, size: int) -> tuple:
        header = self.headers.get("Range", "")
        if not header.startswith("bytes=") or "," in header:
            return 0, max(size - 1, 0)

        first, _, last = header[len("bytes="):].partition("-")
        try:
            if not first:
                if int(last) == 0:
                    return None if size else (0, 0)
                start = max(size - int(last), 0)
                end = size - 1
            else:
                start = int(first)
                end = int(last) if last else size - 1
        except ValueError:
            return 0, max(size - 1, 0)

        if start >= size:
            return None if size else (0, 0)
        if start > end:
            return 0, max(size - 1, 0)

        return start, min(end, size - 1)

    def _send_json(self, payload, status: int = 200, headers: dict = None, cache: str = None):
        try:
            body = json.dumps(payload, indent=2).encode("utf-8")
        except (TypeError, ValueError) as error:
            status = 500
            body = json.dumps({"error": f"response could not be serialized: {error}"}).encode("utf-8")

        self._send_bytes(body, "application/json; charset=utf-8", status, cache=cache, headers=headers)

    def _send_revalidatable_json(self, payload, etag: str):
        if self._etag_matches(etag):
            self._send_not_modified(etag)
            return
        self._send_json(payload, headers={"ETag": etag}, cache="no-cache")

    def _send_revalidatable(self, body: bytes, content_type: str):
        """Static files (Mission Control's own, and a Satellite's assets):
        "no-cache" means a browser keeps a copy but asks every time, so an
        updated page.js is picked up at once and an unchanged one costs a 304
        instead of a full download."""
        etag = f'"{sha256(body).hexdigest()[:16]}"'
        if self._etag_matches(etag):
            self._send_not_modified(etag)
            return
        self._send_bytes(body, content_type, cache="no-cache", headers={"ETag": etag})

    def _etag_matches(self, etag: str) -> bool:
        header = self.headers.get("If-None-Match", "")
        candidates = {value.strip().removeprefix("W/") for value in header.split(",")}
        return etag in candidates or "*" in candidates

    def _send_not_modified(self, etag: str):
        self._responded = True
        self.send_response(304)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

    def _send_text(self, message: str, status: int = 200):
        self._send_bytes(message.encode("utf-8"), "text/plain; charset=utf-8", status)

    def _send_bytes(self, body: bytes, content_type: str, status: int = 200, cache: str = None, headers: dict = None):
        self._responded = True
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache or "no-store")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)
