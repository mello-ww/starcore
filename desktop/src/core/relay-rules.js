// The relay's rules: what the page may ask the server, what goes out with a request, what
// comes back to the page, and when the session changes. Plain functions over plain values, so
// each rule is tested without the shell. `headers` is always an array of [name, value].

import path from "node:path";

export const SESSION_COOKIE = "starcore_session";
export const LENGTH_HEADER = "x-starcore-body-length";
export const TRANSFER_HEADER = "x-starcore-transfer";
// Set by the shell itself on every request of the page, over anything the page wrote there:
// the number the shell knows the request by, so it can tell which one the page abandoned.
export const REQUEST_HEADER = "x-starcore-request";
export const SMALL_BODY_LIMIT = 1048576;
// The origin of the app page: the only one whose documents the app's address answers.
export const APP_ORIGIN = "starcore://app";

const API_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const STATIC_METHODS = new Set(["GET", "HEAD"]);
const READS = STATIC_METHODS;

// The two requests that open a session: a token left from a session that died elsewhere must
// not ride along with them.
const SIGN_IN_PATHS = new Set(["/api/auth/login", "/api/auth/setup"]);
const SIGN_OUT_PATH = "/api/auth/logout";
const AUTH_PREFIX = "/api/auth/";

// Never passed to the server: the page's own credentials and where it says it comes from (the
// shell holds the session, and the page's origin means nothing to a server), the shell's two
// headers, and what describes one connection rather than the request.
const NOT_SENT = new Set([
    "cookie", "origin", "referer", "authorization", LENGTH_HEADER, TRANSFER_HEADER, REQUEST_HEADER,
    "host", "connection", "content-length", "transfer-encoding", "accept-encoding",
    "keep-alive", "proxy-authorization", "proxy-connection", "te", "trailer", "upgrade", "expect",
]);

// Never passed to the page: the session, and what describes the connection to the server.
const NOT_RETURNED = new Set([
    "set-cookie", "set-cookie2", "connection", "keep-alive", "transfer-encoding",
    "proxy-authenticate", "proxy-connection", "trailer", "upgrade",
]);

const TRANSFER_ID = /^[A-Za-z0-9_-]{8,64}$/;
const DECLARED_LENGTH = /^\d{1,16}$/;
const TOKEN = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x7e]{1,4096}$/;

function header(headers, name) {
    const found = headers.find(([key]) => key.toLowerCase() === name);
    return found ? found[1] : undefined;
}

// A path that is not under /api/ as written, but would be once decoded or with its case
// folded: a server or a proxy before it that reads it that way would answer from /api/ what
// the rules here took for a static file.
function apiInDisguise(pathname) {
    let decoded;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        return true;
    }
    return /^\/+api(\/|$)/i.test(decoded);
}

export function classify(method, pathname) {
    const verb = String(method).toUpperCase();
    if (pathname.startsWith("/api/")) {
        return API_METHODS.has(verb) ? { kind: "api" } : { kind: "refused", status: 405 };
    }
    if (apiInDisguise(pathname)) return { kind: "refused", status: 404 };
    return STATIC_METHODS.has(verb) ? { kind: "static" } : { kind: "refused", status: 405 };
}

// Who may ask the app's address for anything. The session rides on every request the relay
// forwards, so the relay answers only the app's own documents: the app page and what shares
// its origin, by the origin the engine below says started the request. A request with no one
// behind it is the shell's own (a window it loads or reloads) and only reads. Anything else
// (a page of another site framed in the window, a document of the server that is sandboxed
// and so has no origin of its own) is not answered at all: in a browser the session cookie
// would not go with such a request either.
export function askerAllowed(method, initiatorOrigin) {
    if (initiatorOrigin === APP_ORIGIN) return true;
    return initiatorOrigin === undefined && READS.has(String(method).toUpperCase());
}

// The engine below starts some requests without showing them to the shell's filter (a
// download a page of the app's origin asks for): one the filter never judged can only read.
export function unseenAllowed(method) {
    return READS.has(String(method).toUpperCase());
}

// What the page may use an address for. Under /api/ a Satellite's files are served beside its
// data: the page may read them, show them as an image, a media or a document, or save them,
// and nothing else. Above all it never loads one as a script, a worker or a style sheet,
// whatever asks for it and whatever type the file claims.
const API_RESOURCES = new Set(["xhr", "image", "media", "font", "mainFrame", "subFrame", "other", "ping"]);

export function resourceAllowed(pathname, resourceType) {
    return !pathname.startsWith("/api/") || API_RESOURCES.has(resourceType);
}

export function outgoingHeaders(headers, { kind, pathname, token }) {
    const out = [];
    for (const [name, value] of headers) {
        const key = name.toLowerCase();
        if (!NOT_SENT.has(key)) out.push([key, value]);
    }
    if (kind === "api" && token && !SIGN_IN_PATHS.has(pathname)) {
        out.push(["authorization", `Bearer ${token}`]);
    }
    return out;
}

function essence(contentType) {
    return String(contentType ?? "").split(";")[0].trim().toLowerCase();
}

// Every type a Content-Type names: a header the server repeated reaches here as one list, and
// the engine below may take any of its parts.
function typeParts(contentType) {
    return String(contentType ?? "").split(",").map((part) => essence(part));
}

// A type the page would run as a script or apply as a style sheet.
function isCode(types) {
    return types.some((type) => /javascript|ecmascript|jscript|livescript/.test(type) || type === "text/css");
}

// A type that could open as a document able to run script in the page's origin: HTML, XML and
// what derives from them, SVG, a multipart stream (each part its own document), no type at
// all, or a list of types. Images, media, JSON, plain text and PDF are not.
function isActiveDocument(types) {
    return types.length !== 1 || types.some((type) => type === "" || /html|xml|xsl|svg|wml|multipart/.test(type));
}

// The headers of an answer the engine below hands over, as a flat list of names and values.
// When it had a copy and the server answered "unchanged" (304), its list as received holds
// only that answer's headers, while its parsed ones are still the copy's (type, length): what
// only the parsed ones hold is added. The list keeps a header the server repeated as it came.
export function storedHeaders(rawHeaders, parsedHeaders) {
    const present = new Set();
    for (let index = 0; index < rawHeaders.length; index += 2) present.add(String(rawHeaders[index]).toLowerCase());
    const added = [];
    for (const [name, value] of Object.entries(parsedHeaders ?? {})) {
        if (present.has(name.toLowerCase())) continue;
        for (const each of Array.isArray(value) ? value : [value]) added.push(name, String(each));
    }
    return [...rawHeaders, ...added];
}

// Headers of a server's answer, as the page gets them. Under /api/ a Satellite's files are
// served beside its data, so nothing there may run with the page's reach: code comes back as
// plain text (a download still saves it, a script tag or an import refuses it), an active
// document is sandboxed, and no type is ever guessed.
export function incomingHeaders(headers, { kind }) {
    const encoding = essence(header(headers, "content-encoding"));
    const decoded = encoding !== "" && encoding !== "identity";
    const api = kind === "api";
    const types = typeParts(headers.filter(([name]) => name.toLowerCase() === "content-type").map(([, value]) => value).join(","));
    const back = [];
    for (const [name, value] of headers) {
        const key = name.toLowerCase();
        if (NOT_RETURNED.has(key)) continue;
        // the body reaches the page unpacked, so its packed form's length would cut it short
        if (decoded && (key === "content-encoding" || key === "content-length")) continue;
        if (api && key === "x-content-type-options") continue;
        if (api && key === "content-type" && isCode(types)) continue;
        back.push([name, value]);
    }
    if (api) {
        if (isCode(types)) back.push(["content-type", "text/plain; charset=utf-8"]);
        back.push(["x-content-type-options", "nosniff"]);
        if (isActiveDocument(types)) back.push(["content-security-policy", "sandbox"]);
    }
    return back;
}

function sessionCookie(setCookies) {
    for (const line of Array.isArray(setCookies) ? setCookies : []) {
        const [pair, ...attributes] = String(line).split(";");
        const equals = pair.indexOf("=");
        if (equals < 0 || pair.slice(0, equals).trim() !== SESSION_COOKIE) continue;
        let value = pair.slice(equals + 1).trim();
        if (value.length >= 2 && value.startsWith("\"") && value.endsWith("\"")) value = value.slice(1, -1);
        const expired = attributes.some((attribute) => /^\s*max-age\s*=\s*-?0*\s*$/i.test(attribute));
        return { value, expired };
    }
    return null;
}

// What an answer does to the session the shell holds. A token is only ever taken from the
// server's own sign-in routes, so no other route can swap the session for one of its choosing;
// a cleared cookie ends it wherever it comes from.
export function sessionChange(method, pathname, status, setCookies) {
    const ok = status >= 200 && status < 300;
    const cookie = sessionCookie(setCookies);
    if (cookie && (cookie.value === "" || cookie.expired)) return { clear: true };
    if (cookie && ok && pathname.startsWith(AUTH_PREFIX)) {
        return TOKEN.test(cookie.value) ? { token: cookie.value } : null;
    }
    if (ok && String(method).toUpperCase() === "POST" && pathname === SIGN_OUT_PATH) return { clear: true };
    return null;
}

// How a request's body goes out. The server reads a body by its Content-Length, and the page
// cannot set that header itself: it declares the length in the shell's header (a file), or the
// shell reads a small body whole to learn it.
export function bodyPlan(method, headers) {
    const verb = String(method).toUpperCase();
    if (verb === "GET" || verb === "HEAD") return { kind: "none" };
    const declared = header(headers, LENGTH_HEADER);
    if (declared === undefined) return { kind: "buffer", limit: SMALL_BODY_LIMIT };
    const length = DECLARED_LENGTH.test(declared) ? Number(declared) : NaN;
    if (!Number.isSafeInteger(length)) {
        return { kind: "refused", status: 400, error: "The declared body length is not a whole number of bytes." };
    }
    const transfer = header(headers, TRANSFER_HEADER);
    return { kind: "declared", length, transfer: typeof transfer === "string" && TRANSFER_ID.test(transfer) ? transfer : null };
}

// The sign-in request says which kind of device asks, so the session shows under that name in
// the server's list of sessions. Anything that is not the expected JSON object passes as is.
export function withDeviceName(pathname, bodyText, deviceName) {
    if (pathname !== "/api/auth/login") return bodyText;
    let body;
    try {
        body = JSON.parse(bodyText);
    } catch {
        return bodyText;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) return bodyText;
    return JSON.stringify({ ...body, device_name: deviceName });
}

export function redirectAllowed(location, serverOrigin) {
    if (typeof location !== "string" || location === "") return false;
    try {
        return new URL(location, `${serverOrigin}/`).origin === serverOrigin;
    } catch {
        return false;
    }
}

// The address a path is asked at: the server's origin with the path and query exactly as
// given, or null. The path is appended, never resolved against the origin (a path that starts
// with two slashes would then name another host), and one the address parser would rewrite
// (dot segments, a backslash, a space, a fragment) is refused: what the rules above judged
// is what goes out.
export function upstreamUrl(serverOrigin, pathname, search) {
    if (typeof pathname !== "string" || typeof search !== "string") return null;
    if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;
    if (search !== "" && !search.startsWith("?")) return null;
    let url;
    try {
        url = new URL(serverOrigin + pathname + search);
    } catch {
        return null;
    }
    if (url.origin !== serverOrigin || url.pathname !== pathname || url.search !== search || url.hash !== "") return null;
    return url.href;
}

// The file of the copy shipped in the app that answers a path, or null. The path is decoded
// once and refused if it then holds anything that could step out of the folder, before it is
// resolved: the same answer on every system.
export function shippedFile(root, pathname) {
    if (typeof pathname !== "string" || !pathname.startsWith("/")) return null;
    let decoded;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        return null;
    }
    if (/[\\\0:]/.test(decoded)) return null;
    if (decoded === "/") return path.join(root, "index.html");
    const segments = decoded.slice(1).split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return null;
    const file = path.resolve(root, ...segments);
    return file.startsWith(root + path.sep) ? file : null;
}
