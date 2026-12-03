import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import {
    APP_ORIGIN,
    LENGTH_HEADER,
    REQUEST_HEADER,
    SESSION_COOKIE,
    SMALL_BODY_LIMIT,
    TRANSFER_HEADER,
    askerAllowed,
    bodyPlan,
    classify,
    incomingHeaders,
    outgoingHeaders,
    redirectAllowed,
    resourceAllowed,
    sessionChange,
    shippedFile,
    storedHeaders,
    unseenAllowed,
    upstreamUrl,
    withDeviceName,
} from "../src/core/relay-rules.js";

const page = [["Cookie", "a=b"], ["Origin", "starcore://app"], ["Referer", "starcore://app/"], ["Authorization", "Bearer page"],
    ["X-StarCore-Body-Length", "5"], ["X-StarCore-Transfer", "abcdefgh"], ["Range", "bytes=0-9"], ["Content-Type", "application/json"]];

const lower = (headers) => Object.fromEntries(headers.map(([name, value]) => [name.toLowerCase(), value]));

test("the names the shell and the page agree on", () => {
    assert.equal(SESSION_COOKIE, "starcore_session");
    assert.equal(LENGTH_HEADER, "x-starcore-body-length");
    assert.equal(TRANSFER_HEADER, "x-starcore-transfer");
    assert.equal(SMALL_BODY_LIMIT, 1048576);
});

test("paths under /api/ are relayed, the rest are static and read-only", () => {
    assert.deepEqual(classify("POST", "/api/x"), { kind: "api" });
    assert.deepEqual(classify("GET", "/ui/renderer.js"), { kind: "static" });
    assert.deepEqual(classify("HEAD", "/"), { kind: "static" });
    assert.deepEqual(classify("POST", "/ui/renderer.js"), { kind: "refused", status: 405 });
    assert.deepEqual(classify("GET", "/apiary"), { kind: "static" });
    assert.deepEqual(classify("get", "/api/x"), { kind: "api" });
});

test("a method the server has no use for is refused", () => {
    for (const method of ["CONNECT", "TRACE", "OPTIONS", "PROPFIND", ""]) {
        assert.deepEqual(classify(method, "/api/x"), { kind: "refused", status: 405 }, method);
    }
});

test("going out: the page's credentials and the shell's headers are dropped, the token added", () => {
    const out = Object.fromEntries(outgoingHeaders(page, { kind: "api", pathname: "/api/x", token: "t0k" }));
    assert.deepEqual(out, { range: "bytes=0-9", "content-type": "application/json", authorization: "Bearer t0k" });
});

test("going out: what belongs to one connection is not passed on", () => {
    const hop = [["Host", "app"], ["Connection", "keep-alive"], ["Content-Length", "5"], ["Transfer-Encoding", "chunked"],
        ["Accept-Encoding", "gzip, br"], ["Expect", "100-continue"], ["Upgrade", "websocket"], ["Accept", "application/json"]];
    assert.deepEqual(Object.fromEntries(outgoingHeaders(hop, { kind: "api", pathname: "/api/x", token: null })),
        { accept: "application/json" });
});

test("no token on static files, on sign-in or on first setup", () => {
    for (const [kind, pathname] of [["static", "/app.js"], ["api", "/api/auth/login"], ["api", "/api/auth/setup"]]) {
        assert.equal(Object.fromEntries(outgoingHeaders(page, { kind, pathname, token: "t0k" })).authorization, undefined);
    }
});

test("coming back: Set-Cookie never reaches the page", () => {
    const back = incomingHeaders([["Set-Cookie", "starcore_session=t; HttpOnly"], ["Content-Type", "application/json"], ["ETag", "\"1\""]], { kind: "api" });
    assert.deepEqual(back.map(([name]) => name.toLowerCase()), ["content-type", "etag", "x-content-type-options"]);
    const page = incomingHeaders([["set-cookie", "starcore_session=t"], ["Cache-Control", "no-cache"]], { kind: "static" });
    assert.deepEqual(page, [["Cache-Control", "no-cache"]]);
});

test("code under /api/ comes back as plain text, active documents sandboxed", () => {
    const type = (value) => Object.fromEntries(incomingHeaders([["Content-Type", value]], { kind: "api" }).map(([n, v]) => [n.toLowerCase(), v]));
    for (const code of ["text/javascript", "application/javascript; charset=utf-8", "text/css", "application/ecmascript",
        "Text/JavaScript", "application/x-javascript", "text/css;charset=utf-8"]) {
        assert.equal(type(code)["content-type"], "text/plain; charset=utf-8", code);
        assert.equal(type(code)["x-content-type-options"], "nosniff");
    }
    for (const active of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/xml", "application/rss+xml",
        "TEXT/HTML; charset=utf-8", "application/xml"]) {
        assert.equal(type(active)["content-security-policy"], "sandbox", active);
    }
    assert.equal(type("image/jpeg")["content-security-policy"], undefined);
    assert.equal(type("image/jpeg")["content-type"], "image/jpeg");
    assert.equal(type("application/pdf")["content-security-policy"], undefined);
    assert.equal(Object.fromEntries(incomingHeaders([["Content-Type", "text/javascript"]], { kind: "static" }))["Content-Type"], "text/javascript");
});

test("nothing under /api/ is ever guessed to be a script or a page", () => {
    assert.equal(lower(incomingHeaders([["Content-Type", "application/json"]], { kind: "api" }))["x-content-type-options"], "nosniff");
    const untyped = lower(incomingHeaders([["Content-Length", "3"]], { kind: "api" }));
    assert.equal(untyped["x-content-type-options"], "nosniff");
    assert.equal(untyped["content-security-policy"], "sandbox");
    const twice = incomingHeaders([["Content-Type", "text/javascript"], ["X-Content-Type-Options", "nosniff"]], { kind: "api" });
    assert.equal(twice.filter(([name]) => name.toLowerCase() === "x-content-type-options").length, 1);
    assert.equal(twice.filter(([name]) => name.toLowerCase() === "content-type").length, 1);
});

test("a body the engine below already decoded loses the headers of its packed form", () => {
    const back = lower(incomingHeaders([["Content-Encoding", "gzip"], ["Content-Length", "120"], ["Content-Type", "text/css"]], { kind: "static" }));
    assert.deepEqual(back, { "content-type": "text/css" });
    const plain = lower(incomingHeaders([["Content-Encoding", "identity"], ["Content-Length", "120"]], { kind: "static" }));
    assert.equal(plain["content-length"], "120");
    const hop = lower(incomingHeaders([["Connection", "close"], ["Transfer-Encoding", "chunked"], ["Keep-Alive", "timeout=5"], ["ETag", "\"1\""]], { kind: "static" }));
    assert.deepEqual(hop, { etag: "\"1\"" });
});

test("the session is taken at sign-in and dropped at sign-out", () => {
    assert.deepEqual(sessionChange("POST", "/api/auth/login", 200, ["starcore_session=abc123; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800"]), { token: "abc123" });
    assert.deepEqual(sessionChange("POST", "/api/auth/logout", 200, []), { clear: true });
    assert.deepEqual(sessionChange("GET", "/api/x", 200, ["starcore_session=; Max-Age=0"]), { clear: true });
    assert.equal(sessionChange("GET", "/api/x", 401, []), null);
    assert.equal(sessionChange("GET", "/api/x", 200, ["other=1"]), null);
});

test("a session is only taken from the server's own sign-in routes, on success", () => {
    const cookie = ["starcore_session=abc123; Path=/"];
    assert.deepEqual(sessionChange("POST", "/api/auth/setup", 201, cookie), { token: "abc123" });
    assert.equal(sessionChange("GET", "/api/satellites/any/route", 200, cookie), null);
    assert.equal(sessionChange("GET", "/index.html", 200, cookie), null);
    assert.equal(sessionChange("POST", "/api/auth/login", 401, cookie), null);
    assert.equal(sessionChange("POST", "/api/auth/logout", 500, []), null);
    assert.deepEqual(sessionChange("POST", "/api/auth/login", 200, ["other=1", "starcore_session=\"q1\"; HttpOnly"]), { token: "q1" });
    assert.equal(sessionChange("POST", "/api/auth/login", 200, ["starcore_session=a b"]), null);
    assert.equal(sessionChange("POST", "/api/auth/login", 200, ["xstarcore_session=abc123"]), null);
    assert.equal(sessionChange("POST", "/api/auth/login", 200, undefined), null);
});

test("a body is declared, small, or refused", () => {
    assert.deepEqual(bodyPlan("GET", []), { kind: "none" });
    assert.deepEqual(bodyPlan("HEAD", page), { kind: "none" });
    assert.deepEqual(bodyPlan("POST", [["X-StarCore-Body-Length", "0"]]), { kind: "declared", length: 0, transfer: null });
    assert.deepEqual(bodyPlan("POST", page), { kind: "declared", length: 5, transfer: "abcdefgh" });
    assert.deepEqual(bodyPlan("POST", [["Content-Type", "application/json"]]), { kind: "buffer", limit: 1048576 });
    for (const bad of ["-1", "1.5", "abc", "9007199254740993", "", " 5", "5 ", "0x10", "1e3"]) {
        const plan = bodyPlan("POST", [["X-StarCore-Body-Length", bad]]);
        assert.equal(plan.kind, "refused", bad);
        assert.equal(plan.status, 400, bad);
        assert.equal(typeof plan.error, "string", bad);
    }
    assert.equal(bodyPlan("POST", [["X-StarCore-Body-Length", "5"], ["X-StarCore-Transfer", "no spaces!"]]).transfer, null);
    assert.equal(bodyPlan("POST", [["X-StarCore-Body-Length", "5"], ["X-StarCore-Transfer", "short"]]).transfer, null);
    assert.equal(bodyPlan("PUT", [["x-starcore-body-length", "2147483648"]]).length, 2147483648);
});

test("the sign-in request gains a device name, nothing else changes", () => {
    assert.deepEqual(JSON.parse(withDeviceName("/api/auth/login", "{\"username\":\"u\",\"password\":\"p\"}", "Desktop app")),
        { username: "u", password: "p", device_name: "Desktop app" });
    assert.equal(withDeviceName("/api/auth/login", "not json", "Desktop app"), "not json");
    assert.equal(withDeviceName("/api/auth/login", "[1]", "Desktop app"), "[1]");
    assert.equal(withDeviceName("/api/auth/login", "null", "Desktop app"), "null");
    assert.equal(withDeviceName("/api/other", "{}", "Desktop app"), "{}");
});

test("only a redirect that stays on the server is followed", () => {
    assert.equal(redirectAllowed("/api/y", "http://server.test:8090"), true);
    assert.equal(redirectAllowed("http://server.test:8090/z", "http://server.test:8090"), true);
    assert.equal(redirectAllowed("https://elsewhere.test/", "http://server.test:8090"), false);
    assert.equal(redirectAllowed("//elsewhere.test/", "http://server.test:8090"), false);
    assert.equal(redirectAllowed("https://server.test:8090/z", "http://server.test:8090"), false);
    assert.equal(redirectAllowed("http://server.test/z", "http://server.test:8090"), false);
    assert.equal(redirectAllowed("javascript:alert(1)", "http://server.test:8090"), false);
    assert.equal(redirectAllowed("", "http://server.test:8090"), false);
    assert.equal(redirectAllowed(null, "http://server.test:8090"), false);
});

test("a shipped file never leaves its folder", () => {
    const root = path.resolve("shipped");
    assert.equal(shippedFile(root, "/"), path.join(root, "index.html"));
    assert.equal(shippedFile(root, "/ui/renderer.js"), path.join(root, "ui", "renderer.js"));
    assert.equal(shippedFile(root, "/a%20b.css"), path.join(root, "a b.css"));
    for (const bad of ["/../secret", "/%2e%2e/secret", "/ui/..%5c..%5csecret", "/\0", "/%00", "/ui/%zz", "/c:/secret",
        "/ui/file.js:stream", "ui/renderer.js", "", "/ui/"]) {
        assert.equal(shippedFile(root, bad), null, bad);
    }
});

test("the address asked of the server is the server's, whatever the path looks like", () => {
    assert.equal(upstreamUrl("http://server.test:8090", "/api/x", "?a=1"), "http://server.test:8090/api/x?a=1");
    assert.equal(upstreamUrl("https://server.test", "/", ""), "https://server.test/");
    assert.equal(upstreamUrl("http://server.test:8090", "/a%20b.css", ""), "http://server.test:8090/a%20b.css");
    for (const bad of ["//elsewhere.test/api/x", "/api/../app.js", "/api\\..\\x", "api/x", "", "/a b", "@elsewhere.test/", ":80/x", "/x#y", "/x?y"]) {
        assert.equal(upstreamUrl("http://server.test:8090", bad, ""), null, bad);
    }
    assert.equal(upstreamUrl("http://server.test:8090", "/api/x", "a=1"), null);
    assert.equal(upstreamUrl("http://server.test:8090", "/api/x", "?a=1#frag"), null);
});

test("under /api/ the page gets data, media and documents, never script or style", () => {
    for (const type of ["xhr", "image", "media", "font", "mainFrame", "subFrame", "other", "ping"]) {
        assert.equal(resourceAllowed("/api/satellites/any/files/x", type), true, type);
    }
    for (const type of ["script", "stylesheet", "object", "webSocket", "cspReport", "something new", "", undefined]) {
        assert.equal(resourceAllowed("/api/satellites/any/assets/page.js", type), false, String(type));
    }
    for (const type of ["script", "stylesheet", "mainFrame", "image", "font", "xhr"]) {
        assert.equal(resourceAllowed("/ui/renderer.js", type), true, type);
    }
    assert.equal(resourceAllowed("/apiary.js", "script"), true);
});

test("the shell's own mark on a request never reaches the server", () => {
    assert.equal(REQUEST_HEADER, "x-starcore-request");
    const out = outgoingHeaders([["X-StarCore-Request", "17"], ["Accept", "*/*"]], { kind: "api", pathname: "/api/x", token: null });
    assert.deepEqual(out, [["accept", "*/*"]]);
});

test("a type the engine below could read as a document is sandboxed, however it is written", () => {
    const back = (value) => lower(incomingHeaders([["Content-Type", value]], { kind: "api" }));
    for (const odd of ["text/plain, text/html", "text/html, text/plain", "image/png,text/html", "multipart/x-mixed-replace; boundary=x",
        "text/xsl", "application/vnd.something+html", "text/x-html", ",", "text/vnd.wap.wml"]) {
        assert.equal(back(odd)["content-security-policy"], "sandbox", odd);
    }
    for (const plain of ["image/png", "audio/flac", "video/mp4", "application/json", "text/plain; charset=utf-8", "application/pdf",
        "application/octet-stream"]) {
        assert.equal(back(plain)["content-security-policy"], undefined, plain);
    }
});

test("every script type the engine below knows comes back as plain text", () => {
    const back = (value) => lower(incomingHeaders([["Content-Type", value]], { kind: "api" }));
    for (const code of ["text/jscript", "text/livescript", "text/x-ecmascript", "text/javascript1.5", "application/x-javascript",
        "text/plain, text/javascript", "text/css, text/plain"]) {
        assert.equal(back(code)["content-type"], "text/plain; charset=utf-8", code);
    }
});

test("a Content-Type given twice counts as both", () => {
    const back = lower(incomingHeaders([["Content-Type", "text/plain"], ["Content-Type", "text/html"]], { kind: "api" }));
    assert.equal(back["content-security-policy"], "sandbox");
    const code = incomingHeaders([["Content-Type", "text/plain"], ["content-type", "text/javascript"]], { kind: "api" });
    assert.deepEqual(code.filter(([name]) => name.toLowerCase() === "content-type"), [["content-type", "text/plain; charset=utf-8"]]);
});

test("the app's address answers the app's own documents and the shell, no one else", () => {
    assert.equal(APP_ORIGIN, "starcore://app");
    // the app page, and what shares its origin
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) assert.equal(askerAllowed(method, APP_ORIGIN), true, method);
    // the shell itself (a window it loads or reloads) has no one behind the request: it only reads
    assert.equal(askerAllowed("GET", undefined), true);
    assert.equal(askerAllowed("head", undefined), true);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(askerAllowed(method, undefined), false, method);
    // a sandboxed document (an opaque origin), a page of another site framed in the window, the shell's own page
    for (const other of ["null", "http://127.0.0.1:8090", "https://elsewhere.test", "starcore://shell", "starcore://app/", "starcore://app.evil",
        "STARCORE://APP", "", null, 5]) {
        assert.equal(askerAllowed("GET", other), false, String(other));
        assert.equal(askerAllowed("POST", other), false, String(other));
    }
});

test("a request the shell's filter never saw can only read", () => {
    assert.equal(unseenAllowed("GET"), true);
    assert.equal(unseenAllowed("head"), true);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", ""]) assert.equal(unseenAllowed(method), false, method);
});

test("a path that only another reading would put under /api/ is refused", () => {
    for (const path of ["/%61pi/satellites/x/assets/page.js", "/API/x", "/Api/x", "/api%2Fx", "/%2Fapi/x", "/api", "/API", "/%61%70%69/x",
        "/api%2f..%2fx", "/%E0%A4%A/x"]) {
        assert.equal(classify("GET", path).kind, "refused", path);
    }
    assert.deepEqual(classify("GET", "/api/x"), { kind: "api" });
    for (const path of ["/apiary", "/ui/api/x.js", "/media/host.js", "/icons/a%20b.svg", "/", "/api-docs.html"]) {
        assert.deepEqual(classify("GET", path), { kind: "static" }, path);
    }
});

// A copy the network stack kept and the server called unchanged (304): the list as received
// holds only the 304's headers, the parsed ones still the copy's type and length.
test("an answer revalidated from the cache keeps the copy's headers, and a repeated one stays repeated", () => {
    const raw = ["ETag", '"abc"', "Cache-Control", "no-cache", "Date", "Thu, 03 Dec 2026 21:00:00 GMT"];
    const parsed = { etag: '"abc"', "cache-control": "no-cache", date: "Thu, 03 Dec 2026 21:00:00 GMT",
        "content-type": "text/javascript; charset=utf-8", "content-length": "20" };
    assert.deepEqual(storedHeaders(raw, parsed), [...raw, "content-type", "text/javascript; charset=utf-8", "content-length", "20"]);

    const twice = ["Content-Type", "text/plain", "Content-Type", "text/html"];
    assert.deepEqual(storedHeaders(twice, { "content-type": "text/plain" }), twice);
    assert.deepEqual(storedHeaders(["X-A", "1"], { "set-cookie": ["a=1", "b=2"], "x-a": "1" }),
        ["X-A", "1", "set-cookie", "a=1", "set-cookie", "b=2"]);
    assert.deepEqual(storedHeaders(["X-A", "1"], undefined), ["X-A", "1"]);
});
