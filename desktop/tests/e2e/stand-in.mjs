// A stand-in for a StarCore server, for the shell's end-to-end run: just enough of the API's
// shape (a session cookie at sign-in, a bearer token after it, ranges, uploads read by their
// Content-Length) to exercise the relay. It listens on the loopback address only and keeps a
// record of what reached it, which the run reads to check what the shell sent.

import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

export const TOKEN = "e2e-token";
const PAGE_ROOT = fileURLToPath(new URL("./page/", import.meta.url));
// the web client's own shared modules, served as a server serves them, for the checks that use them
const UI_ROOT = fileURLToPath(new URL("../../../mission_control/ui/", import.meta.url));
const WEB_ROOT = fileURLToPath(new URL("../../../mission_control/", import.meta.url));
const TYPES_MORE = { ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };

// In its web client form, the stand-in serves the web client itself and the least of the API
// it needs to start: one Satellite, which has a page of its own and no shared interface.
const OWN_PAGE_SATELLITE = {
    name: "Own", version: "1.0.0", author: "", description: "A test Satellite with a page of its own.",
    section_of: null, type: "native", origin: "official", enabled: true, status: "running", commands: [],
    state: {}, page: { module: "page.js" }, configurable: false, icon_name: null, icon: null, icons: {},
    provides: [], ui: null,
};
const WEB_CLIENT_API = {
    "/api/auth/status": { bootstrapped: true, authenticated: true, username: "tester" },
    "/api/status": {
        engine: "StarCore", running: true, uptime_seconds: 5, commands: 0,
        satellites: { total: 1, native: 1, link: 0, addons: 0 },
        build: { version: "0.2.0", channel: "dev" }, updates: null,
        mission_control: { enabled: true, running: true, url: null },
    },
    "/api/satellites": { satellites: [OWN_PAGE_SATELLITE], catalog_revision: "1" },
    "/api/commands": { commands: [] },
};
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

// Two minutes of silence: 44.1 kHz, 16 bits, two channels. Its bytes are a header then zeros,
// so any range of it is made on the spot.
const MEDIA_SECONDS = 120;
const MEDIA_DATA = MEDIA_SECONDS * 44100 * 4;
const MEDIA_SIZE = 44 + MEDIA_DATA;

function mediaHeader() {
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + MEDIA_DATA, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(2, 22);
    header.writeUInt32LE(44100, 24);
    header.writeUInt32LE(44100 * 4, 28);
    header.writeUInt16LE(4, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(MEDIA_DATA, 40);
    return header;
}

function mediaBytes(start, end) {
    const bytes = Buffer.alloc(end - start + 1);
    if (start < 44) mediaHeader().copy(bytes, 0, start, Math.min(44, end + 1));
    return bytes;
}

function json(res, status, value, headers = {}) {
    const body = Buffer.from(JSON.stringify(value));
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store", ...headers });
    res.end(body);
}

// Zeros, written as fast as the connection takes them.
function zeros(res, total, onClose) {
    const chunk = Buffer.alloc(256 * 1024);
    let left = total;
    const write = () => {
        while (left > 0) {
            const piece = left >= chunk.length ? chunk : chunk.subarray(0, left);
            left -= piece.length;
            if (!res.write(piece)) return void res.once("drain", write);
        }
        res.end();
    };
    res.on("close", () => onClose(left));
    write();
}

// `secure` is a `{ key, cert }` pair: the stand-in then answers over https with that certificate.
export function startStandIn({ token = TOKEN, webClient = false, secure = null } = {}) {
    const record = { requests: [], signIns: [], openStreams: 0, uploadsCutShort: 0, cutAt: 0, cookiesSeen: 0 };

    function handle(req, res) {
        const url = new URL(req.url, "http://stand-in");
        const authorization = req.headers.authorization ?? null;
        if (req.headers.cookie !== undefined) record.cookiesSeen += 1;
        record.requests.push({ method: req.method, path: url.pathname, search: url.search, authorization, headers: { ...req.headers } });

        if (webClient) return webClientAnswer(req, res, url);
        if (!url.pathname.startsWith("/api/")) return staticFile(req, res, url);

        if (url.pathname === "/api/auth/login" && req.method === "POST") {
            return readBody(req, res, (body) => {
                let fields = null;
                try { fields = JSON.parse(body.toString()); } catch { /* recorded as null */ }
                record.signIns.push({ fields, authorization });
                json(res, 200, { user: { username: "tester" } },
                    { "Set-Cookie": `starcore_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` });
            });
        }
        if (authorization !== `Bearer ${token}`) {
            req.resume();
            return json(res, 401, { error: "Sign in first." });
        }
        if (url.pathname === "/api/auth/logout" && req.method === "POST") {
            req.resume();
            return json(res, 200, { message: "Logged out." }, { "Set-Cookie": "starcore_session=; Path=/; HttpOnly; Max-Age=0" });
        }
        if (url.pathname === "/api/ping") return json(res, 200, { ok: true }, { "X-Stand-In": "pong" });
        if (url.pathname === "/api/echo") return json(res, 200, { headers: req.headers });
        if (url.pathname === "/api/set-cookie") return json(res, 200, { ok: true }, { "Set-Cookie": "probe=1; Path=/" });
        if (url.pathname === "/api/redirect-same") { req.resume(); res.writeHead(302, { Location: "/api/ping", "Content-Length": 0 }); return res.end(); }
        if (url.pathname === "/api/redirect-away") { req.resume(); res.writeHead(302, { Location: "http://127.0.0.1:1/api/ping", "Content-Length": 0 }); return res.end(); }
        if (url.pathname === "/api/module.js") {
            res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
            return res.end("window.ranFromApi = true; export default 1;");
        }
        if (url.pathname === "/api/classic.js") {
            res.writeHead(200, { "Content-Type": "application/javascript" });
            return res.end("window.ranClassicFromApi = true;");
        }
        // a body of script served with whatever type the request names, for the checks on odd
        // types; `body` replaces it with a document of the request's own
        if (url.pathname === "/api/typed") {
            res.writeHead(200, { "Content-Type": url.searchParams.get("type") ?? "" });
            return res.end(url.searchParams.get("body")
                ?? "<!doctype html><title>typed</title><script>document.title = 'ran'; window.ranTyped = true;</script>");
        }
        // text that never ends: a document a window is still reading
        if (url.pathname === "/api/drip") {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            record.openStreams += 1;
            // enough at once for a window to start showing it, then a line at a time
            res.write("drip\n".repeat(512));
            const timer = setInterval(() => res.write("drip\n"), 50);
            res.on("close", () => {
                clearInterval(timer);
                record.openStreams -= 1;
            });
            return undefined;
        }
        if (url.pathname === "/api/style.css") {
            res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
            return res.end("body { outline: 7px solid rgb(1, 2, 3); }");
        }
        if (url.pathname === "/api/doc.html") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            return res.end("<!doctype html><title>doc</title><p>A document.</p><script>document.title = 'ran';</script>");
        }
        if (url.pathname === "/api/download.bin") {
            const total = 5 * 1024 * 1024;
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": total,
                "Content-Disposition": "attachment; filename=\"download.bin\"" });
            return zeros(res, total, () => {});
        }
        if (url.pathname === "/api/stream") {
            const total = Number(url.searchParams.get("bytes"));
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": total });
            record.openStreams += 1;
            return zeros(res, total, () => { record.openStreams -= 1; });
        }
        if (url.pathname === "/api/media.wav") return media(req, res);
        if (url.pathname === "/api/upload" && req.method === "POST") return upload(req, res, url.searchParams.has("slow"));
        return json(res, 404, { error: "No such route." });
    }

    function webClientAnswer(req, res, url) {
        if (url.pathname === "/api/satellites/Own/assets/page.js") {
            res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
            return res.end("window.ownPageRan = true; export function mount() { return () => {}; }");
        }
        if (url.pathname.startsWith("/api/")) {
            req.resume();
            const known = WEB_CLIENT_API[url.pathname];
            return known ? json(res, 200, known) : json(res, 404, { error: "No such route." });
        }
        const name = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
        const file = path.resolve(WEB_ROOT, name);
        if (!file.startsWith(WEB_ROOT) || name.includes("..") || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            return res.end("Not found.");
        }
        const body = fs.readFileSync(file);
        const type = TYPES[path.extname(file)] ?? TYPES_MORE[path.extname(file)] ?? "application/octet-stream";
        res.writeHead(200, { "Content-Type": type, "Content-Length": body.length, "Cache-Control": "no-cache" });
        return res.end(req.method === "HEAD" ? undefined : body);
    }

    function staticFile(req, res, url) {
        const shared = url.pathname.startsWith("/ui/");
        const name = url.pathname === "/" ? "index.html" : url.pathname.slice(shared ? 4 : 1);
        const file = path.join(shared ? UI_ROOT : PAGE_ROOT, name);
        if (name.includes("/") || name.includes("\\") || name.includes("..") || !fs.existsSync(file)) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            return res.end("Not found.");
        }
        let body = fs.readFileSync(file);
        const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
        if (req.headers["if-none-match"] === etag) { res.writeHead(304, { ETag: etag, "Cache-Control": "no-cache" }); return res.end(); }
        const headers = { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", ETag: etag, "Cache-Control": "no-cache" };
        // one file goes out packed, to check that it reaches the page whole
        if (name === "packed.css") { body = zlib.gzipSync(body); headers["Content-Encoding"] = "gzip"; }
        headers["Content-Length"] = body.length;
        res.writeHead(200, headers);
        return res.end(req.method === "HEAD" ? undefined : body);
    }

    function media(req, res) {
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] !== "" ? Math.min(Number(range[2]), MEDIA_SIZE - 1) : MEDIA_SIZE - 1;
        if (start > end) { res.writeHead(416, { "Content-Range": `bytes */${MEDIA_SIZE}` }); return res.end(); }
        const headers = { "Content-Type": "audio/wav", "Accept-Ranges": "bytes", "Content-Length": end - start + 1 };
        if (range) headers["Content-Range"] = `bytes ${start}-${end}/${MEDIA_SIZE}`;
        res.writeHead(range ? 206 : 200, headers);
        return res.end(mediaBytes(start, end));
    }

    // Like the server it stands in for, an upload is read by its Content-Length and nothing else.
    function upload(req, res, slow) {
        const declared = req.headers["content-length"];
        if (declared === undefined || req.headers["transfer-encoding"] !== undefined) {
            req.resume();
            return json(res, 411, { error: "A Content-Length is required." });
        }
        const hash = createHash("sha256");
        let bytes = 0;
        const read = () => {
            req.on("data", (chunk) => {
                bytes += chunk.length;
                hash.update(chunk);
                // a slow reader, so that an upload is still going out when the page abandons it
                if (slow) {
                    req.pause();
                    setTimeout(() => req.resume(), 20).unref();
                }
            });
            req.on("end", () => json(res, 200, { bytes, sha256: hash.digest("hex"), contentType: req.headers["content-type"] ?? null }));
        };
        req.on("close", () => {
            if (req.complete) return;
            record.uploadsCutShort += 1;
            record.cutAt = Date.now();
        });
        read();
        return undefined;
    }

    function readBody(req, res, then) {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => then(Buffer.concat(chunks)));
    }

    let server = null;
    let port = 0;

    async function start() {
        server = secure ? https.createServer(secure, handle) : http.createServer(handle);
        await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(port, "127.0.0.1", resolve);
        });
        port = server.address().port;
        return `${secure ? "https" : "http"}://127.0.0.1:${port}`;
    }

    async function stop() {
        const closing = server;
        server = null;
        await new Promise((resolve) => {
            closing.close(resolve);
            closing.closeAllConnections();
        });
    }

    return { record, start, stop, mediaSeconds: MEDIA_SECONDS };
}
