// The `starcore` scheme and its handler. On a server's partition the handler is the relay:
// `starcore://app/` is that server's web client, its files taken from the server or from the
// copy shipped in the app, its `/api/` requests forwarded with the session the shell holds.
// On the shell's own partition it serves the shell's pages at `starcore://shell/` and nothing
// else. The rules themselves live in `core/`; this file applies them.

import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

import { protocol } from "electron";

import { LoadSource } from "../core/load-source.js";
import { progressGate } from "../core/progress.js";
import {
    REQUEST_HEADER,
    askerAllowed,
    bodyPlan,
    classify,
    incomingHeaders,
    outgoingHeaders,
    resourceAllowed,
    sessionChange,
    shippedFile,
    unseenAllowed,
    withDeviceName,
} from "../core/relay-rules.js";
import { deviceName } from "./platform.js";
import { forward, refusal } from "./upstream.js";

const SCHEME = "starcore";
const SIGN_IN_PATH = "/api/auth/login";
const PROGRESS_INTERVAL_MS = 100;

const TYPES = new Map([
    [".css", "text/css; charset=utf-8"],
    [".html", "text/html; charset=utf-8"],
    [".js", "text/javascript; charset=utf-8"],
    [".json", "application/json; charset=utf-8"],
    [".svg", "image/svg+xml"],
    [".png", "image/png"],
    [".jpg", "image/jpeg"],
    [".jpeg", "image/jpeg"],
    [".webp", "image/webp"],
    [".ico", "image/x-icon"],
]);

// The shell's own pages load nothing but their own files.
const SHELL_POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
    + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Before the app is ready: the scheme behaves like https for the page (a secure context,
// fetch, streamed bodies), and is never registered with the system.
export function registerScheme() {
    protocol.registerSchemesAsPrivileged([
        { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
    ]);
}

// A file from a folder of the app, by the path asked. Only ever read, never listed.
async function localFile(method, root, pathname, extraHeaders = []) {
    const file = shippedFile(root, pathname);
    if (file === null) return refusal(404, "Not found.");
    let size;
    try {
        const stat = await fs.promises.stat(file);
        if (!stat.isFile()) return refusal(404, "Not found.");
        size = stat.size;
    } catch {
        return refusal(404, "Not found.");
    }
    const headers = new Headers([
        ["content-type", TYPES.get(path.extname(file).toLowerCase()) ?? "application/octet-stream"],
        ["content-length", String(size)],
        ["cache-control", "no-store"],
        ["x-content-type-options", "nosniff"],
        ...extraHeaders,
    ]);
    if (method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers });
}

// The server's answer as the page gets it: same status and body, headers by the rules.
function returned(upstream, kind) {
    const headers = new Headers();
    for (const [name, value] of incomingHeaders([...upstream.headers], { kind })) headers.append(name, value);
    return new Response(upstream.body, { status: upstream.status, headers });
}

// Registers the handler on one partition's session. With a `server`, the partition is that
// server's and the handler is its relay; without one, the partition is the shell's own and
// only the shell's pages (`pagesRoot`) are served. Returns the load's source of files and the
// probe that tells whether the server answers, for the window that watches for its return.
export function handleFor(ses, { server = null, store = null, shippedRoot = null, pagesRoot = null, onProgress = null }) {
    async function probe() {
        const answer = await forward({ ses, server, method: "GET", pathname: "/", search: "", headers: [],
            plan: { kind: "none" }, signal: AbortSignal.timeout(4000) });
        const ok = answer.status === 200;
        answer.body?.cancel().catch(() => {});
        return ok;
    }

    const source = server ? new LoadSource({ probe }) : null;

    // The requests of the page that are still running, by the number the shell marked each
    // with. The handler below is not told when the page abandons a request (a cancelled
    // upload, a media element that seeks, a window that closes); the session's request
    // events are, and that is where the server's side of it gets abandoned too.
    const running = new Map();
    // ... and which page made each one, so an upload's progress goes back to that page only.
    const owners = new Map();
    // The marks the shell gave out itself: a request that reaches the handler with one of
    // them has been through the filter below, which judged what it is for and who asks.
    const judged = new Set();

    function ownAddress(address) {
        try {
            const url = new URL(address);
            return url.protocol === `${SCHEME}:` ? url : null;
        } catch {
            return null;
        }
    }

    if (server) {
        // What the app's address is asked for, and by whom: a use the rules refuse (a script
        // or a style sheet from /api/), or a document that is not the app's own asking,
        // never leaves the app.
        ses.webRequest.onBeforeRequest((details, callback) => {
            const url = ownAddress(details.url);
            const refused = Boolean(url) && url.host === "app"
                && !(resourceAllowed(url.pathname, details.resourceType) && askerAllowed(details.method, details.initiatorOrigin));
            callback({ cancel: refused });
        });
        ses.webRequest.onBeforeSendHeaders((details, callback) => {
            if (!ownAddress(details.url)) return callback({});
            const requestHeaders = {};
            for (const [name, value] of Object.entries(details.requestHeaders)) {
                if (name.toLowerCase() !== REQUEST_HEADER) requestHeaders[name] = value;
            }
            requestHeaders[REQUEST_HEADER] = String(details.id);
            judged.add(String(details.id));
            if (Number.isInteger(details.webContentsId)) owners.set(String(details.id), details.webContentsId);
            return callback({ requestHeaders });
        });
        ses.webRequest.onCompleted((details) => {
            running.delete(String(details.id));
            owners.delete(String(details.id));
            judged.delete(String(details.id));
        });
        ses.webRequest.onErrorOccurred((details) => {
            const mark = String(details.id);
            running.get(mark)?.abort();
            running.delete(mark);
            owners.delete(mark);
            judged.delete(mark);
        });
    }

    async function staticFile(request, url, signal) {
        const isPage = url.pathname === "/" || url.pathname === "/index.html";
        const mode = isPage ? await source.begin() : source.mode;
        if (mode === "shipped") return localFile(request.method, shippedRoot, url.pathname);
        const headers = outgoingHeaders([...request.headers], { kind: "static", pathname: url.pathname, token: null });
        const upstream = await forward({ ses, server, method: request.method, pathname: url.pathname, search: url.search,
            headers, plan: { kind: "none" }, signal });
        return returned(upstream, "static");
    }

    async function api(request, url, signal, mark) {
        const asked = [...request.headers];
        const plan = bodyPlan(request.method, asked);
        if (plan.kind === "refused") return refusal(plan.status, plan.error);
        const pathname = url.pathname;
        const headers = outgoingHeaders(asked, { kind: "api", pathname, token: store.token(server.id) });
        const owner = owners.get(mark);
        let onSent;
        if (plan.kind === "declared" && plan.transfer && onProgress && owner !== undefined) {
            const gate = progressGate(PROGRESS_INTERVAL_MS);
            onSent = (sent) => {
                if (gate(sent, plan.length)) onProgress({ contentsId: owner, transfer: plan.transfer, sent, total: plan.length });
            };
        }
        const upstream = await forward({
            ses, server, method: request.method, pathname, search: url.search, headers, body: request.body, plan, signal,
            rewrite: pathname === SIGN_IN_PATH ? (text) => withDeviceName(pathname, text, deviceName()) : null,
            onSent,
        });
        const change = sessionChange(request.method, pathname, upstream.status, upstream.headers.getSetCookie());
        if (change?.token) store.setToken(server.id, change.token);
        else if (change?.clear) store.clearToken(server.id);
        return returned(upstream, "api");
    }

    async function handle(request) {
        const url = new URL(request.url);
        if (server && url.host === "app") {
            const route = classify(request.method, url.pathname);
            if (route.kind === "refused") return refusal(route.status, "This request is not allowed here.");
            // a mark the shell did not give out is no mark: the filter never saw this request
            const stated = request.headers.get(REQUEST_HEADER);
            const mark = stated !== null && judged.has(stated) ? stated : null;
            if (mark === null && !unseenAllowed(request.method)) return refusal(403, "This request is not allowed here.");
            const control = new AbortController();
            if (mark) running.set(mark, control);
            return route.kind === "api" ? api(request, url, control.signal, mark) : staticFile(request, url, control.signal);
        }
        if (!server && url.host === "shell") {
            if (request.method !== "GET" && request.method !== "HEAD") return refusal(405, "This request is not allowed here.");
            return localFile(request.method, pagesRoot, url.pathname, [["content-security-policy", SHELL_POLICY]]);
        }
        return refusal(404, "Not found.");
    }

    ses.protocol.handle(SCHEME, (request) => handle(request).catch(() => refusal(502, "The request could not be relayed.")));
    return { source, probe };
}
