# Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Windows desktop app that shows Mission Control for a StarCore server, holds the
session itself, and keeps music playing with the window closed.

**Architecture:** An Electron shell in `desktop/`. The page always lives at `starcore://app/`;
the scheme's handler (the relay) serves Mission Control's files, from the server or from a copy
shipped in the app, and forwards `/api/` to the active server with the session token it holds.
Every rule that decides something (headers, the token, refusals, window policy, bridge
messages) is a plain function in `desktop/src/core/`, tested with `node --test` without
Electron; `desktop/src/main/` only wires those rules to Electron. Mission Control learns the
host through one module, `mission_control/ui/host.js`, inert in a browser.

**Tech Stack:** Electron 45.6.0 (pinned exactly; the spike's version), Node built-ins only at
runtime, ES modules (`"type": "module"`), CommonJS for the two sandboxed preload scripts
(`.cjs`), `electron-builder` for the installer, `node --test` for tests.

**Spec:** `docs/project/desktop-design.md`

## Global Constraints

- Origins: the app page is exactly `starcore://app/` (hash routes); the shell's own pages are
  `starcore://shell/`. The scheme is registered `standard`, `secure`, `supportFetchAPI`,
  `stream`, and its handler is registered on **each** partition's session.
- Session cookie name: `starcore_session`. The relay sends `Authorization: Bearer <token>`,
  only on `/api/` paths, and never on `/api/auth/login` or `/api/auth/setup`.
- The shell's two request headers: `X-StarCore-Body-Length` and `X-StarCore-Transfer`. Small
  body limit: `1048576` bytes. Progress is sent at most every `100` ms, plus once at the end.
- A request with a body is **never** passed to `net.fetch` or `session.fetch` (it holds the
  whole body in memory and crashes at 2 GB). Bodies go out through Node's `http`/`https` with
  an explicit `Content-Length`; the Engine does not read chunked bodies.
- Every window: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`,
  `webviewTag: false`, `webSecurity: true`. Only the app window and the servers window have a
  preload script.
- No listening socket anywhere in `desktop/`. No `setAsDefaultProtocolClient`.
- Bridge object: `window.starcoreHost`. IPC channels: `host:playback`, `host:command`,
  `host:transfer-progress`, `host:show-servers`, `host:open-in-browser`. Every handler checks
  the sender first.
- Partition per server: `persist:server-<id>`, `<id>` from `crypto.randomUUID()`.
- No Satellite named in `desktop/` or in the Mission Control additions, comments included
  (`engine/tests/test_client_modularity.py`). No Engine change, no UI contract change.
- No host name, path or address from the owner's machines in code, tests or docs; tests use
  `http://server.test:8090` and `127.0.0.1`.
- Local runs use an isolated Engine with its own data dir and a test account, never the real
  configuration; the app is started with `--user-data-dir=<a temp folder>` for every test run.
- Files stored with LF: check `git diff --stat` before each commit. Commit only the task's
  files, no attribution lines, never push.

## Review Focus

1. **The server goes away and comes back** (sleep, a dropped network) while the app is open:
   Mission Control's "cannot reach" state shows, the app recovers without a restart, and one
   page load never mixes server files with shipped files. Pinned in Task 4 (`LoadSource`) and
   Task 5 (e2e: stop and restart the stand-in).
2. **A session that died elsewhere** (expired, revoked from another device) with a token still
   stored: sign-in must work. The stale token is not sent on the sign-in request and the new
   one replaces it. Pinned in Task 2.
3. **Two servers**: one server's token is never sent to the other, and switching closes the
   first server's window and abandons its requests. Pinned in Task 2 (the relay is built for
   one server) and Task 6.
4. **Uploads that go wrong**: an empty file, a cancel halfway, a body shorter or longer than
   declared, a declared length that is not a number. No hang, no progress after the end, a
   clear error. Pinned in Task 2 (`bodyPlan`) and Task 7 (e2e cancel).
5. **Closing with a transfer running**: Mission Control's `beforeunload` guard
   (`mission_control/ui/transfers.js`) silently blocks the close in Electron. The shell asks
   "Transfers are running. Close anyway?" in a native dialog. Pinned in Task 5.
6. **Server text in native interface**: a title with line breaks, control characters, `&`
   (a menu accelerator on Windows) or 5,000 characters must show as plain, short text. Pinned
   in Task 7 (`cleanPlayback`) and Task 9 (`trayModel`).

---

## File structure

```
desktop/
  package.json  README.md  electron-builder.yml
  src/core/        servers.js  relay-rules.js  load-source.js  window-policy.js
                   bridge-rules.js  progress.js  tray-model.js  store.js
  src/main/        main.js  scheme.js  upstream.js  windows.js  tray.js  platform.js
  src/preload/     app.cjs  shell.cjs
  src/pages/       servers.html  servers.js  servers.css
  tests/           servers.test.mjs  relay-rules.test.mjs  load-source.test.mjs
                   window-policy.test.mjs  bridge-rules.test.mjs  progress.test.mjs
                   tray-model.test.mjs  store.test.mjs
  tests/e2e/       stand-in.mjs  run.mjs  page/…
mission_control/ui/host.js          mission_control/tests/host.test.mjs
```

`src/core/` imports nothing from Electron. `src/main/platform.js` is the only file allowed a
Windows-only call.

---

# D1, the shell

### Task 1: The folder, and the list of servers

**Files:**
- Create: `desktop/package.json`, `desktop/README.md`, `desktop/src/core/servers.js`,
  `desktop/tests/servers.test.mjs`
- Modify: `.github/workflows/ci.yml` (the `web` job's `node --test` line gains
  `desktop/tests/*.test.mjs`), `.gitignore` (`desktop/node_modules/`, `desktop/dist/`)

**Interfaces:**
- Produces: `normalizeOrigin(text: string) -> { ok: true, origin: string } | { ok: false, error: string }`;
  `emptyState() -> { servers: [], active: null }`;
  `addServer(state, { name, origin }, makeId) -> state` (the new one becomes active);
  `removeServer(state, id) -> state` (active moves to the first left, or `null`);
  `setActive(state, id) -> state`; `activeServer(state) -> { id, name, origin } | null`;
  `partitionFor(id) -> "persist:server-" + id`. All return new objects.

- [ ] **Step 1: Write the failing tests** in `desktop/tests/servers.test.mjs`

```js
test("an address becomes an origin", () => {
    assert.deepEqual(normalizeOrigin(" http://server.test:8090/ "), { ok: true, origin: "http://server.test:8090" });
    assert.deepEqual(normalizeOrigin("server.test:8090"), { ok: true, origin: "http://server.test:8090" });
    assert.deepEqual(normalizeOrigin("HTTPS://Server.Test"), { ok: true, origin: "https://server.test" });
});
test("anything but an origin is refused", () => {
    for (const bad of ["", "ftp://server.test", "http://user:pw@server.test", "http://server.test/app",
        "http://server.test/?a=1", "http://server.test/#x", "starcore://app", "javascript:alert(1)"]) {
        assert.equal(normalizeOrigin(bad).ok, false, bad);
    }
});
test("the first server added is active, and removing the active one moves on", () => {
    let state = addServer(emptyState(), { name: "Home", origin: "http://server.test:8090" }, () => "a");
    state = addServer(state, { name: "Other", origin: "https://other.test" }, () => "b");
    assert.equal(state.active, "b");
    state = removeServer(state, "b");
    assert.equal(state.active, "a");
    assert.equal(removeServer(state, "a").active, null);
    assert.equal(partitionFor("a"), "persist:server-a");
});
test("a name is trimmed, capped at 60 characters, and defaults to the host", () => {
    const state = addServer(emptyState(), { name: "  ", origin: "http://server.test:8090" }, () => "a");
    assert.equal(state.servers[0].name, "server.test:8090");
});
```

- [ ] **Step 2: Run** `node --test desktop/tests/servers.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Write `desktop/package.json`** (`name: "starcore-desktop"`, `private: true`,
  `type: "module"`, `main: "src/main/main.js"`, `version` equal to the repository's `VERSION`
  file, scripts `start: "electron ."`, `test: "node --test tests/*.test.mjs"`,
  `e2e: "electron tests/e2e/run.mjs"`; `devDependencies`: `electron` `45.6.0` exactly; no
  `dependencies`) **and implement `servers.js`**.
- [ ] **Step 4: Run** the test. Expected: PASS. Run `npm install` in `desktop/` (it downloads
  Electron, about 100 MB; ask the owner first).
- [ ] **Step 5: Commit** `desktop: the app's folder and its list of servers - an address becomes an origin or is refused, one server active at a time, a storage partition for each`

### Task 2: The relay's rules

**Files:**
- Create: `desktop/src/core/relay-rules.js`, `desktop/tests/relay-rules.test.mjs`

**Interfaces:**
- Produces (all pure; `headers` is an array of `[name, value]`, names compared lowercase):
  - `SESSION_COOKIE`, `LENGTH_HEADER = "x-starcore-body-length"`,
    `TRANSFER_HEADER = "x-starcore-transfer"`, `SMALL_BODY_LIMIT = 1048576`
  - `classify(method, pathname) -> { kind: "api" } | { kind: "static" } | { kind: "refused", status: 405 }`
  - `outgoingHeaders(headers, { kind, pathname, token }) -> Array<[string, string]>`
  - `incomingHeaders(headers, { kind }) -> Array<[string, string]>`
  - `sessionChange(method, pathname, status, setCookies: string[]) -> { token: string } | { clear: true } | null`
  - `bodyPlan(method, headers) -> { kind: "none" } | { kind: "declared", length: number, transfer: string | null } | { kind: "buffer", limit: number } | { kind: "refused", status: 400, error: string }`
  - `withDeviceName(pathname, bodyText, deviceName) -> string`
  - `redirectAllowed(location, serverOrigin) -> boolean`
  - `shippedFile(root, pathname) -> string | null` (an absolute path inside `root`, `index.html`
    for `/`, else `null`)

- [ ] **Step 1: Write the failing tests**

```js
const page = [["Cookie", "a=b"], ["Origin", "starcore://app"], ["Referer", "starcore://app/"], ["Authorization", "Bearer page"],
    ["X-StarCore-Body-Length", "5"], ["X-StarCore-Transfer", "abcdefgh"], ["Range", "bytes=0-9"], ["Content-Type", "application/json"]];

test("paths under /api/ are relayed, the rest are static and read-only", () => {
    assert.deepEqual(classify("POST", "/api/x"), { kind: "api" });
    assert.deepEqual(classify("GET", "/ui/renderer.js"), { kind: "static" });
    assert.deepEqual(classify("POST", "/ui/renderer.js"), { kind: "refused", status: 405 });
    assert.deepEqual(classify("GET", "/apiary"), { kind: "static" });
});
test("going out: the page's credentials and the shell's headers are dropped, the token added", () => {
    const out = Object.fromEntries(outgoingHeaders(page, { kind: "api", pathname: "/api/x", token: "t0k" }));
    assert.deepEqual(out, { range: "bytes=0-9", "content-type": "application/json", authorization: "Bearer t0k" });
});
test("no token on static files, on sign-in or on first setup", () => {
    for (const [kind, pathname] of [["static", "/app.js"], ["api", "/api/auth/login"], ["api", "/api/auth/setup"]]) {
        assert.equal(Object.fromEntries(outgoingHeaders(page, { kind, pathname, token: "t0k" })).authorization, undefined);
    }
});
test("coming back: Set-Cookie never reaches the page", () => {
    const back = incomingHeaders([["Set-Cookie", "starcore_session=t; HttpOnly"], ["ETag", "\"1\""]], { kind: "api" });
    assert.deepEqual(back.map(([name]) => name.toLowerCase()), ["etag"]);
});
test("code under /api/ comes back as plain text, active documents sandboxed", () => {
    const type = (value) => Object.fromEntries(incomingHeaders([["Content-Type", value]], { kind: "api" }).map(([n, v]) => [n.toLowerCase(), v]));
    for (const code of ["text/javascript", "application/javascript; charset=utf-8", "text/css", "application/ecmascript"]) {
        assert.equal(type(code)["content-type"], "text/plain; charset=utf-8", code);
        assert.equal(type(code)["x-content-type-options"], "nosniff");
    }
    for (const active of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/xml", "application/rss+xml"]) {
        assert.equal(type(active)["content-security-policy"], "sandbox", active);
    }
    assert.equal(type("image/jpeg")["content-security-policy"], undefined);
    assert.equal(Object.fromEntries(incomingHeaders([["Content-Type", "text/javascript"]], { kind: "static" }))["Content-Type"], "text/javascript");
});
test("the session is taken at sign-in and dropped at sign-out", () => {
    assert.deepEqual(sessionChange("POST", "/api/auth/login", 200, ["starcore_session=abc123; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800"]), { token: "abc123" });
    assert.deepEqual(sessionChange("POST", "/api/auth/logout", 200, []), { clear: true });
    assert.deepEqual(sessionChange("GET", "/api/x", 200, ["starcore_session=; Max-Age=0"]), { clear: true });
    assert.equal(sessionChange("GET", "/api/x", 401, []), null);
    assert.equal(sessionChange("GET", "/api/x", 200, ["other=1"]), null);
});
test("a body is declared, small, or refused", () => {
    assert.deepEqual(bodyPlan("GET", []), { kind: "none" });
    assert.deepEqual(bodyPlan("POST", [["X-StarCore-Body-Length", "0"]]), { kind: "declared", length: 0, transfer: null });
    assert.deepEqual(bodyPlan("POST", page), { kind: "declared", length: 5, transfer: "abcdefgh" });
    assert.deepEqual(bodyPlan("POST", [["Content-Type", "application/json"]]), { kind: "buffer", limit: 1048576 });
    for (const bad of ["-1", "1.5", "abc", "9007199254740993", ""]) {
        assert.equal(bodyPlan("POST", [["X-StarCore-Body-Length", bad]]).kind, "refused", bad);
    }
    assert.equal(bodyPlan("POST", [["X-StarCore-Body-Length", "5"], ["X-StarCore-Transfer", "no spaces!"]]).transfer, null);
});
test("the sign-in request gains a device name, nothing else changes", () => {
    assert.deepEqual(JSON.parse(withDeviceName("/api/auth/login", "{\"username\":\"u\",\"password\":\"p\"}", "Desktop app")),
        { username: "u", password: "p", device_name: "Desktop app" });
    assert.equal(withDeviceName("/api/auth/login", "not json", "Desktop app"), "not json");
    assert.equal(withDeviceName("/api/other", "{}", "Desktop app"), "{}");
});
test("only a redirect that stays on the server is followed", () => {
    assert.equal(redirectAllowed("/api/y", "http://server.test:8090"), true);
    assert.equal(redirectAllowed("http://server.test:8090/z", "http://server.test:8090"), true);
    assert.equal(redirectAllowed("https://elsewhere.test/", "http://server.test:8090"), false);
    assert.equal(redirectAllowed("//elsewhere.test/", "http://server.test:8090"), false);
});
test("a shipped file never leaves its folder", () => {
    const root = path.resolve("shipped");
    assert.equal(shippedFile(root, "/"), path.join(root, "index.html"));
    assert.equal(shippedFile(root, "/ui/renderer.js"), path.join(root, "ui", "renderer.js"));
    for (const bad of ["/../secret", "/%2e%2e/secret", "/ui/..%5c..%5csecret", "/\0"]) {
        assert.equal(shippedFile(root, bad), null, bad);
    }
});
```

- [ ] **Step 2: Run** `node --test desktop/tests/relay-rules.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `relay-rules.js`.** `outgoingHeaders` also drops `host`,
  `connection`, `content-length` and `transfer-encoding`, and lowercases the names it keeps.
  `incomingHeaders` keeps the names it passes through as given and writes the ones it sets in
  lowercase. `shippedFile` decodes the path once and refuses one that then holds a `\`, a NUL
  or a `..` segment, before resolving (the same answer on Windows and Linux).
  A transfer id is valid when it matches `/^[A-Za-z0-9_-]{8,64}$/`. A code type is any
  `Content-Type` whose essence contains `javascript` or `ecmascript`, or is `text/css`; an
  active type is `text/html`, `application/xhtml+xml`, `image/svg+xml`, or anything ending in
  `/xml` or `+xml`.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `desktop: the relay's rules - what goes out and comes back, the session taken from Set-Cookie and never shown to the page, code under /api/ made plain text, active documents sandboxed, a body declared or small`

### Task 3: Window policy

**Files:**
- Create: `desktop/src/core/window-policy.js`, `desktop/tests/window-policy.test.mjs`

**Interfaces:**
- Produces: `APP_URL = "starcore://app/"`, `SERVERS_URL = "starcore://shell/servers.html"`;
  `mayNavigate(kind: "app" | "shell" | "file", targetUrl) -> boolean`;
  `openDecision(url) -> { action: "file", url } | { action: "external", url } | { action: "deny" }`;
  `permissionAllowed(kind, permission) -> boolean`;
  `browserUrl(serverOrigin, route) -> string | null`.

- [ ] **Step 1: Write the failing tests**

```js
test("the app window only ever shows the app page", () => {
    assert.equal(mayNavigate("app", "starcore://app/#/satellite/x"), true);
    for (const bad of ["starcore://app/api/files/x.html", "starcore://app/other.html", "starcore://shell/servers.html",
        "https://elsewhere.test/", "file:///C:/x.html", "starcore://app/?x=1"]) {
        assert.equal(mayNavigate("app", bad), false, bad);
    }
    assert.equal(mayNavigate("shell", "starcore://shell/servers.html"), true);
    assert.equal(mayNavigate("shell", "starcore://app/"), false);
    assert.equal(mayNavigate("file", "starcore://app/api/files/x.pdf"), false);
});
test("a new window is a file of the server, the system's browser, or nothing", () => {
    assert.deepEqual(openDecision("starcore://app/api/files/x.pdf"), { action: "file", url: "starcore://app/api/files/x.pdf" });
    assert.deepEqual(openDecision("https://github.com/x/y/releases"), { action: "external", url: "https://github.com/x/y/releases" });
    for (const bad of ["starcore://app/", "starcore://shell/servers.html", "file:///C:/x", "javascript:alert(1)", "ms-settings:", "not a url"]) {
        assert.deepEqual(openDecision(bad), { action: "deny" }, bad);
    }
});
test("permissions are refused unless listed", () => {
    assert.equal(permissionAllowed("app", "clipboard-sanitized-write"), true);
    assert.equal(permissionAllowed("app", "fullscreen"), true);
    assert.equal(permissionAllowed("file", "fullscreen"), true);
    for (const no of ["media", "geolocation", "notifications", "openExternal", "clipboard-read", "fileSystem", "hid", "serial", "usb"]) {
        assert.equal(permissionAllowed("app", no), false, no);
    }
    assert.equal(permissionAllowed("file", "clipboard-sanitized-write"), false);
});
test("the page names a route, the shell builds the address", () => {
    assert.equal(browserUrl("http://server.test:8090", "#/satellite/x"), "http://server.test:8090/#/satellite/x");
    assert.equal(browserUrl("http://server.test:8090", ""), "http://server.test:8090/");
    for (const bad of ["https://elsewhere.test", "//elsewhere.test", "#" + "a".repeat(400), "#/a b", 7]) {
        assert.equal(browserUrl("http://server.test:8090", bad), null, String(bad));
    }
});
```

- [ ] **Step 2: Run** `node --test desktop/tests/window-policy.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** A route is `""` or matches `/^#\/[A-Za-z0-9_\-.~%\/]{0,300}$/`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `desktop: the window policy - the app window shows only the app page, a new window is a server file or the system's browser, permissions refused unless listed`

### Task 4: Where a load's files come from, and what is kept on disk

**Files:**
- Create: `desktop/src/core/load-source.js`, `desktop/src/core/store.js`,
  `desktop/tests/load-source.test.mjs`, `desktop/tests/store.test.mjs`

**Interfaces:**
- Produces:
  - `class LoadSource { constructor({ probe: () => Promise<boolean>, timeoutMs = 3000 }); async begin() -> "server" | "shipped"; get mode }`.
    `begin()` is called for each request of the page itself (`/` or `/index.html`); every other
    static request of that load reads `mode`.
  - `createStore({ read, write, encrypt, decrypt, canEncrypt }) -> { state(), save(state), token(id), setToken(id, token), clearToken(id) }`.
    `read(name) -> string | null`, `write(name, text)`; files `servers.json` and `tokens.json`
    (each token `base64(encrypt(token))`).

- [ ] **Step 1: Write the failing tests**

```js
test("a load takes the server when it answers, the shipped copy when it does not", async () => {
    assert.equal(await new LoadSource({ probe: async () => true }).begin(), "server");
    assert.equal(await new LoadSource({ probe: async () => false }).begin(), "shipped");
    assert.equal(await new LoadSource({ probe: async () => { throw new Error("down"); } }).begin(), "shipped");
});
test("a server that does not answer in time counts as away", async () => {
    const slow = new LoadSource({ probe: () => new Promise((resolve) => setTimeout(() => resolve(true), 200)), timeoutMs: 20 });
    assert.equal(await slow.begin(), "shipped");
});
test("the mode holds until the next load begins", async () => {
    let up = true;
    const source = new LoadSource({ probe: async () => up });
    await source.begin();
    up = false;
    assert.equal(source.mode, "server");
    assert.equal(await source.begin(), "shipped");
});
test("tokens are written encrypted and read back", () => {
    const files = new Map();
    const store = createStore({ read: (n) => files.get(n) ?? null, write: (n, t) => files.set(n, t),
        encrypt: (t) => Buffer.from("enc:" + t), decrypt: (b) => b.toString().slice(4), canEncrypt: () => true });
    store.setToken("a", "secret-token");
    assert.equal(files.get("tokens.json").includes("secret-token"), false);
    assert.equal(store.token("a"), "secret-token");
    store.clearToken("a");
    assert.equal(store.token("a"), null);
});
test("without encryption a token lives in memory only", () => {
    const files = new Map();
    const store = createStore({ read: () => null, write: (n, t) => files.set(n, t), encrypt: null, decrypt: null, canEncrypt: () => false });
    store.setToken("a", "secret-token");
    assert.equal(store.token("a"), "secret-token");
    assert.equal(files.has("tokens.json"), false);
});
test("a damaged file is an empty list, not a crash", () => {
    const store = createStore({ read: () => "{not json", write: () => {}, encrypt: null, decrypt: null, canEncrypt: () => false });
    assert.deepEqual(store.state(), { servers: [], active: null });
});
```

- [ ] **Step 2: Run** both test files. Expected: FAIL.
- [ ] **Step 3: Implement both modules.** `store.state()` drops any entry whose `origin` fails
  `normalizeOrigin` (Task 1). A token that fails to decrypt is treated as absent.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `desktop: one source of files per page load, and the servers and tokens kept on disk, tokens encrypted or in memory only`

### Task 5: The running shell

**Files:**
- Create: `desktop/src/main/main.js`, `scheme.js`, `upstream.js`, `windows.js`, `platform.js`,
  `desktop/tests/e2e/stand-in.mjs`, `desktop/tests/e2e/run.mjs`, `desktop/tests/e2e/page/`

**Interfaces:**
- Consumes: Tasks 1 to 4, by the names above.
- Produces:
  - `registerScheme()` (before `app.whenReady`), `handleFor(ses, { server, store, shippedRoot, onProgress }) -> void`
    in `scheme.js`: registers the `starcore` handler on `ses` for **one** server; host `app`
    is the relay, host `shell` serves `desktop/src/pages/` only, any other host is 404.
  - `forward({ server, method, pathname, search, headers, body, plan, signal, onSent }) -> Promise<Response>`
    in `upstream.js`.
  - `openAppWindow(server)`, `openFileWindow(parent, url)`, `openServersWindow()` in `windows.js`.
  - `deviceName() -> string` in `platform.js`: `"Desktop app"`.
  - The stand-in server (`stand-in.mjs`): refuses any `/api/` request without
    `Authorization: Bearer e2e-token` (except `POST /api/auth/login`, which sets the cookie),
    serves a generated video with ranges, `POST /api/upload` answering `{ bytes, sha256 }`,
    `GET /api/stream?bytes=N`, `GET /api/module.js` (JavaScript that sets
    `window.ranFromApi = true`), `GET /api/doc.html`, and its own tiny page at `/`.

- [ ] **Step 1: Write `stand-in.mjs` and the e2e runner.** `run.mjs` starts the stand-in on
  `127.0.0.1:0`, writes a `servers.json` naming it into a fresh `--user-data-dir`, starts the
  app's main with it, drives the window with `webContents.executeJavaScript`, prints one line
  per check (`ok` / `FAILED` and why) and exits non-zero on any failure. Checks for this task:
  1. the page's `location.origin` is `starcore://app` and `isSecureContext` is true;
  2. after `POST /api/auth/login`, `GET /api/ping` answers 200, and neither `document.cookie`
     nor any response header the page can read contains `e2e-token`;
  3. the video plays and seeks to 90 %, 10 % and 50 % (`seeked`, then `currentTime` advances);
  4. `GET /api/stream?bytes=1073741824` is read to the end, first chunk within one second;
  5. `import("/api/module.js")` rejects and `window.ranFromApi` stays undefined;
  6. `location.href = "/api/doc.html"` leaves the window on `starcore://app/`;
  7. `window.open("/api/doc.html")` gives a window whose `window.starcoreHost` is undefined;
  8. `window.open("https://example.invalid/")` opens no window in the app;
  9. a `POST` of 2 MB without a declared length answers 413, one of 100 KB passes;
  10. stopping the stand-in then reloading shows the shipped page; restarting it brings the
      server's page back within 10 seconds without touching the app;
  11. with a `beforeunload` handler that prevents unload, closing the window raises the
      "Transfers are running. Close anyway?" dialog (stubbed in e2e to answer "Close").
- [ ] **Step 2: Run** `npm run e2e` in `desktop/`. Expected: FAILS at the first check (no main).
- [ ] **Step 3: Implement `upstream.js`.** `plan.kind === "none"`: `ses.fetch` with
  `redirect: "manual"`, following a redirect itself only when `redirectAllowed`. Otherwise
  Node's `http.request` / `https.request` with `Content-Length`: `"declared"` pipes
  `Readable.fromWeb(body)` and counts bytes for `onSent`, destroying the request and answering
  502 when the stream ends short of, or runs past, the declared length; `"buffer"` reads up to
  `limit + 1` bytes and answers 413 `{ "error": "The request is too large to send without its length." }`
  past it. For `https`, pass `ca: [...tls.rootCertificates, ...tls.getCACertificates("system")]`
  (check the name against the Node version Electron 45.6 ships). `signal` aborts the upstream
  request. A network error answers 502 `{ "error": "The server cannot be reached." }`.
- [ ] **Step 4: Implement `scheme.js`, `windows.js`, `main.js`.** Single-instance lock; a
  `web-contents-created` guard that applies `mayNavigate`, `openDecision` (via
  `setWindowOpenHandler`) and refuses `will-attach-webview`; `setPermissionRequestHandler` and
  `setPermissionCheckHandler` from `permissionAllowed` on every partition; `will-prevent-unload`
  shows the dialog of Review Focus 5; static files follow `LoadSource` (probe: `GET /` on the
  server through `ses.fetch`); the store is `createStore` over `app.getPath("userData")` and
  `safeStorage`; the relay applies `withDeviceName(pathname, text, deviceName())` to a buffered
  body and `sessionChange` to every `/api/` response, writing or clearing the server's token;
  a file window whose load turns into a download closes itself once the save dialog is
  answered; while a window's mode is `"shipped"` the shell asks
  `GET /api/auth/status` every 5 seconds and reloads the window at the first HTTP answer. The
  shipped copy's root is `../mission_control` from the repository in a development run. With no
  server in the store, `main.js` opens the servers window (an empty page until Task 6).
- [ ] **Step 5: Run** `npm run e2e`. Expected: every check `ok`. Run
  `node --test desktop/tests/*.test.mjs`. Expected: PASS.
- [ ] **Step 6: Commit** `desktop: the shell runs - the starcore scheme serves the page and relays the API for one server, bodies streamed with their length, windows held to the policy, a second window without any bridge`

### Task 6: The servers page

**Files:**
- Create: `desktop/src/preload/shell.cjs`, `desktop/src/pages/servers.html`, `servers.js`,
  `servers.css`
- Modify: `desktop/src/main/main.js`, `windows.js`, `desktop/tests/e2e/run.mjs`

**Interfaces:**
- Consumes: `normalizeOrigin`, `addServer`, `removeServer`, `setActive` (Task 1); the store
  (Task 4); `openAppWindow` (Task 5).
- Produces: `window.starcoreShell` on `starcore://shell/` only:
  `list() -> Promise<{ servers, active }>`, `add(name, address) -> Promise<{ ok, error? }>`,
  `remove(id)`, `open(id)`. IPC channels `shell:list`, `shell:add`, `shell:remove`,
  `shell:open`, each refusing a sender whose URL is not `SERVERS_URL`.

- [ ] **Step 1: Add e2e checks**: with an empty store the servers window opens; `add("Test",
  "<stand-in address>")` then `open(id)` shows the app window and closes the servers window;
  adding `"ftp://x"` answers `{ ok: false }` and adds nothing; `window.starcoreShell` is
  undefined in the app window and `window.starcoreHost` undefined in the servers window;
  opening a second server (a second stand-in with another token) closes the first one's app
  window, and the second stand-in never receives the first one's token; after `remove(id)` its
  token is gone from `tokens.json`.
- [ ] **Step 2: Run** `npm run e2e`. Expected: the new checks FAIL.
- [ ] **Step 3: Implement.** The page lists servers (name, address, Open, Remove) and a form
  (name, address, Add), in Mission Control's visual identity: copy the tokens it needs from
  `mission_control/tokens.css` into `servers.css` (near-black surface, rounded cards, pill
  buttons, the accent for the active server; no gradient, no glow). Removing a server also
  clears its partition's storage (`session.fromPartition(...).clearStorageData()`). `add` probes
  nothing: an unreachable server is added and shows Mission Control's "cannot reach" state.
- [ ] **Step 4: Run** `npm run e2e` and the unit tests. Expected: all pass.
- [ ] **Step 5: Run by hand against an isolated Engine** (a copy of the repository's `engine`,
  `satellites`, `mission_control`, `contracts` and `VERSION` in a temp folder, its own
  `STARCORE_DATA_DIR` and port, a test account): add it, sign in through Mission Control's own
  form, open two Satellites' interfaces, sign out, sign in again. Note the result in the commit
  body; this is the spec's "not covered" item.
- [ ] **Step 6: Commit** `desktop: the servers page - add, open and remove a server, each with its own storage, the first run opens it`

---

# D2, the host in Mission Control

### Task 7: The host module, uploads with their length and progress

**Files:**
- Create: `mission_control/ui/host.js`, `mission_control/tests/host.test.mjs`,
  `desktop/src/preload/app.cjs`, `desktop/src/core/bridge-rules.js`,
  `desktop/src/core/progress.js`, `desktop/tests/bridge-rules.test.mjs`,
  `desktop/tests/progress.test.mjs`
- Modify: `mission_control/ui/transfers.js:267-288` (`sendTracked`), `desktop/src/main/scheme.js`,
  `windows.js`, `desktop/tests/e2e/run.mjs`

**Interfaces:**
- Produces, in `mission_control/ui/host.js` (each takes `win = globalThis` last, for tests):
  `host(win) -> object | null` (`win.starcoreHost` when its `kind` is a non-empty string);
  `uploadHeaders(file, id, win) -> Record<string, string>` (`{}` in a browser);
  `newTransferId(cryptoLike = crypto) -> string` (22 URL-safe characters);
  `onTransferProgress(id, listener, win) -> () => void`;
  `reportPlayback(report, win)`, `onPlaybackCommand(listener, win) -> () => void`;
  `showServers(win)`, `openInBrowser(route, win)`.
- Produces, in `window.starcoreHost` (`app.cjs`): `kind: "desktop"`, `platform`, `version`,
  `reportPlayback({ state, title, artist })`, `onPlaybackCommand(listener) -> unsubscribe`,
  `onTransferProgress(id, listener({ sent, total })) -> unsubscribe`, `showServers()`,
  `openInBrowser(route)`.
- Produces, in `bridge-rules.js`: `trustedSender({ url, isMainFrame }) -> boolean`;
  `cleanPlayback(value) -> { state: "playing" | "paused" | "none", title: string, artist: string } | null`;
  `COMMANDS = ["toggle", "next", "previous"]`.
- Produces, in `progress.js`: `progressGate(intervalMs, now = Date.now) -> (sent, total) => boolean`.

- [ ] **Step 1: Write the failing tests**

```js
// mission_control/tests/host.test.mjs
test("in a browser the host is absent and everything is inert", () => {
    const win = {};
    assert.equal(host(win), null);
    assert.deepEqual(uploadHeaders({ size: 5 }, "abcdefgh", win), {});
    assert.equal(typeof onTransferProgress("abcdefgh", () => {}, win), "function");
    reportPlayback({ state: "playing", title: "t", artist: "a" }, win);
    showServers(win);
});
test("in the app an upload declares its length and its id", () => {
    const win = { starcoreHost: { kind: "desktop" } };
    assert.deepEqual(uploadHeaders({ size: 2147607105 }, "abcdefgh", win),
        { "X-StarCore-Body-Length": "2147607105", "X-StarCore-Transfer": "abcdefgh" });
    assert.match(newTransferId(), /^[A-Za-z0-9_-]{22}$/);
});
test("an object that is not a host is ignored", () => {
    assert.equal(host({ starcoreHost: { kind: "" } }), null);
    assert.equal(host({ starcoreHost: "desktop" }), null);
});
test("sendTracked takes its progress from the host when there is one", async () => {
    // sendThroughFakeHost(file, events) is a helper of this test file: it calls sendTracked with a
    // fake Request class that records setRequestHeader calls, never fires upload progress, and
    // answers 200 once a fake host has delivered `events` to the listener sendTracked registered;
    // it returns { sent: the headers, progressed: what control.progress received }
    const { sent, progressed } = await sendThroughFakeHost({ size: 10 }, [[4, 10], [10, 10]]);
    assert.equal(sent["X-StarCore-Body-Length"], "10");
    assert.deepEqual(progressed, [[4, 10], [10, 10]]);
});

// desktop/tests/bridge-rules.test.mjs
test("only the app page's main frame is heard", () => {
    assert.equal(trustedSender({ url: "starcore://app/#/x", isMainFrame: true }), true);
    for (const no of [{ url: "starcore://app/", isMainFrame: false }, { url: "starcore://app/api/doc.html", isMainFrame: true },
        { url: "starcore://shell/servers.html", isMainFrame: true }, { url: "https://elsewhere.test/", isMainFrame: true }]) {
        assert.equal(trustedSender(no), false, no.url);
    }
});
test("a playback report is cleaned or dropped", () => {
    assert.deepEqual(cleanPlayback({ state: "playing", title: "A\nB\u0007 & C", artist: "x".repeat(5000), extra: 1 }),
        { state: "playing", title: "A B & C", artist: "x".repeat(200) });
    assert.deepEqual(cleanPlayback({ state: "none" }), { state: "none", title: "", artist: "" });
    for (const bad of [null, "playing", { state: "exploding" }, { state: "playing", title: 7 }]) {
        assert.equal(cleanPlayback(bad), null);
    }
});

// desktop/tests/progress.test.mjs
test("progress passes at most every interval, and always at the end", () => {
    let now = 0;
    const gate = progressGate(100, () => now);
    assert.equal(gate(1, 10), true);
    now = 50; assert.equal(gate(2, 10), false);
    now = 60; assert.equal(gate(10, 10), true);
    now = 70; assert.equal(gate(10, 10), false);
});
```

- [ ] **Step 2: Run** `node --test mission_control/tests/host.test.mjs desktop/tests/bridge-rules.test.mjs desktop/tests/progress.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `host.js`, then `sendTracked`.** Its signature becomes
  `sendTracked(url, file, control, { win = globalThis, Request = win.XMLHttpRequest } = {})`.
  When hosted it sets the two headers before `send`, subscribes with `onTransferProgress(id,
  ({ sent, total }) => control.progress(sent, total))`, and unsubscribes on load, error and
  abort. In a browser nothing changes (`request.upload.onprogress` stays).
- [ ] **Step 4: Implement `bridge-rules.js`, `progress.js`, `app.cjs`**, and in `scheme.js` pass
  `onSent` through a `progressGate(100)` per request to
  `webContents.send("host:transfer-progress", { id, sent, total })`, only to the app window
  that made the request. `cleanPlayback` replaces any run of control characters or line breaks
  with one space, trims, caps at 200 characters. A sandboxed preload may only
  `require("electron")`: `app.cjs` uses `contextBridge` and `ipcRenderer` and exposes nothing
  when `location.href` does not start with `starcore://app/` or it is not the top frame.
- [ ] **Step 5: Add e2e checks and run**: a generated 2 GB file set on a file input through
  the debugger (`DOM.setFileInputFiles`), sent with `sendTracked`: the stand-in's `sha256`
  equals the file's, the main process's working set stays under 400 MB throughout
  (`app.getAppMetrics()` sampled every 250 ms), at least 10 progress callbacks arrive and the
  last is `(size, size)`; an empty file uploads; aborting at 50 % ends the stand-in's request
  and no progress arrives afterwards; a request that declares 10 bytes and sends 5 answers 502
  and the stand-in's request is ended. Expected: all `ok`. Run
  `node --test contracts/ui/tests/web.test.mjs mission_control/tests/*.test.mjs desktop/tests/*.test.mjs`.
- [ ] **Step 6: Commit** `desktop, web: the host - Mission Control finds the app through one module, an upload declares its length and takes its progress from the shell; bridge messages checked in the main process`

### Task 8: Own pages, the servers control, the browser button

**Files:**
- Modify: `mission_control/app.js` (`usesOwnPage` at 172, `mountSatellitePage` at 1322, the
  own/shared toggle at 2009, the top bar), `mission_control/style.css`,
  `desktop/src/main/main.js`, `desktop/tests/e2e/run.mjs`, `stand-in.mjs`

**Interfaces:**
- Consumes: `window.starcoreHost.showServers()`, `openInBrowser(route)` (Task 7);
  `browserUrl` (Task 3); `trustedSender` (Task 7).

- [ ] **Step 1: Add e2e checks** with the stand-in serving a catalog that has one Satellite
  with a `page` and no `ui` document, whose module sets `window.ownPageRan = true`: opening its
  route shows the notice, `window.ownPageRan` stays undefined, and the stand-in saw no request
  for the module; the notice's button calls `host:open-in-browser` with the current hash, and
  the shell (its `shell.openExternal` stubbed) receives `<stand-in address>/#/satellite/<name>`;
  a `host:open-in-browser` carrying `"https://elsewhere.test"` opens nothing; the top bar's
  servers button opens the servers window.
- [ ] **Step 2: Run** `npm run e2e`. Expected: the new checks FAIL.
- [ ] **Step 3: Change `mission_control/app.js`** (a classic script: it reads
  `window.starcoreHost` itself, with the same test as `host()`): when hosted, `usesOwnPage`
  returns false; a Satellite with a `page` and no `ui` document mounts a notice instead of
  importing anything, with this copy: title "Not available in the desktop app", text "This
  Satellite brings its own page, which the desktop app does not run. Open StarCore in your
  browser to use it.", button "Open in browser"; the developer toggle at 2009 is not shown; a
  round button titled "Servers" is added to `#topbar-extras`, with the classes
  `mountTransfersButton` (`mission_control/ui/transfers.js:414`) gives its button. The notice
  uses the existing empty-state styles; add to `style.css` only what is missing.
- [ ] **Step 4: Handle `host:show-servers` and `host:open-in-browser` in `main.js`**, each
  after `trustedSender`; the second through `browserUrl(activeServer.origin, route)` and
  `shell.openExternal`, nothing when it returns `null`.
- [ ] **Step 5: Run** `npm run e2e`, then
  `node --test contracts/ui/tests/web.test.mjs mission_control/tests/*.test.mjs` and
  `cd engine && .venv/Scripts/python -m unittest tests.test_client_modularity`. Expected: PASS.
  Open Mission Control in a browser against the isolated Engine: no servers button, no notice,
  the developer toggle as before.
- [ ] **Step 6: Commit** `desktop, web: no Satellite code with native reach - in the app a Satellite's own page is a notice with a button to the browser, and the top bar opens the servers page`

---

# D3, music with the window closed

### Task 9: The notification area icon

**Files:**
- Create: `desktop/src/core/tray-model.js`, `desktop/tests/tray-model.test.mjs`,
  `desktop/src/main/tray.js`, `desktop/assets/tray.ico`, `desktop/assets/tray.png`
- Modify: `mission_control/media/player.js` (constructor at 63-75, next to the Media Session
  methods at 590), `mission_control/tests/media.test.mjs`, `desktop/src/main/main.js`,
  `windows.js`, `desktop/tests/e2e/run.mjs`

**Interfaces:**
- Consumes: `reportPlayback`, `onPlaybackCommand` (Task 7, `mission_control/ui/host.js`);
  `cleanPlayback`, `COMMANDS`, `trustedSender` (Task 7).
- Produces: `trayModel(playback) -> { tooltip: string, items: Array<{ id: "open" | "toggle" | "next" | "previous" | "servers" | "quit", label: string, enabled: boolean }> }`;
  `closeAction(playback) -> "hide" | "quit"`.

- [ ] **Step 1: Write the failing tests**

```js
// desktop/tests/tray-model.test.mjs
test("the icon says what plays and offers the commands that make sense", () => {
    const playing = trayModel({ state: "playing", title: "Song & Dance", artist: "Someone" });
    assert.equal(playing.tooltip, "Song & Dance - Someone");
    assert.deepEqual(playing.items.map((item) => [item.id, item.label, item.enabled]), [
        ["open", "Open StarCore", true], ["toggle", "Pause", true], ["next", "Next", true],
        ["previous", "Previous", true], ["servers", "Servers", true], ["quit", "Quit", true]]);
    assert.equal(trayModel({ state: "paused", title: "t", artist: "" }).items[1].label, "Play");
    assert.equal(trayModel({ state: "paused", title: "t", artist: "" }).tooltip, "t");
    const idle = trayModel({ state: "none", title: "", artist: "" });
    assert.equal(idle.tooltip, "StarCore");
    assert.deepEqual(idle.items.slice(1, 4).map((item) => item.enabled), [false, false, false]);
});
test("a tooltip fits the system's limit", () => {
    assert.equal(trayModel({ state: "playing", title: "x".repeat(200), artist: "y".repeat(200) }).tooltip.length, 127);
});
test("closing hides the window while audio plays, and quits otherwise", () => {
    assert.equal(closeAction({ state: "playing", title: "", artist: "" }), "hide");
    assert.equal(closeAction({ state: "paused", title: "", artist: "" }), "quit");
    assert.equal(closeAction({ state: "none", title: "", artist: "" }), "quit");
});

// mission_control/tests/media.test.mjs (added)
test("the player tells the host what plays and obeys its commands", async () => {
    const reports = [];
    let command = null;
    const win = { starcoreHost: { kind: "desktop", reportPlayback: (report) => reports.push(report),
        onPlaybackCommand: (listener) => { command = listener; return () => {}; } } };
    // build the Player and start a track the way this file's existing tests do (read its top),
    // passing `win` as the player's window; these two names stand for that
    const player = playerWithHost(win);
    await playTestTrack(player, { title: "Song", artist: "Someone" });
    assert.deepEqual(reports.at(-1), { state: "playing", title: "Song", artist: "Someone" });
    command("toggle");
    assert.deepEqual(reports.at(-1).state, "paused");
});
```

- [ ] **Step 2: Run** `node --test desktop/tests/tray-model.test.mjs mission_control/tests/media.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `tray-model.js`**; labels and order exactly as the test. The menu
  shows `&` literally: `tray.js` doubles it for the system's menu, the model does not.
- [ ] **Step 4: Change `player.js`**: `setupHost()` beside `setupMediaSession()` in the
  constructor, `updateHost()` beside each `updateMediaSession()` call. `updateHost` reports
  `state` (`"none"` without a track, else from `engine.playing`), `title` (`track.title`),
  `artist` (`track.artist || track.album_artist`), and only when one of the three changed.
  `toggle` calls `pause()` or `resume()`, `next` and `previous` the methods of those names.
  The player takes the window as an optional constructor argument, as the test needs.
- [ ] **Step 5: Implement `tray.js` and the close rule.** The app window is created with
  `backgroundThrottling: false`. `host:playback` (after `trustedSender` and `cleanPlayback`)
  updates the icon. On `close`: `closeAction` of the last report; `"hide"` prevents the close
  and hides the window. Once the icon exists it stays until Quit; clicking it shows the
  window. Commands go to the app window as `host:command`. Quit closes for real (Review Focus
  5's dialog still applies). The icon is the existing mark in white, from the app's icon
  sources in `mobile/android/app/src/main/res/`.
- [ ] **Step 6: Add e2e checks and run**: with the stand-in's silent audio playing through a
  page that reports playback, closing the window leaves the process alive and the audio's
  `currentTime` advances 5 seconds in 5 seconds (within 0.5) and a 100 ms timer fires at least
  40 times; the model the tray was given matches the report; sending `toggle` pauses; with
  nothing playing, closing quits. Expected: all `ok`.
- [ ] **Step 7: Listen by hand** against the isolated Engine with generated tracks (sine
  tones): ten minutes with the window closed, across at least two track changes; the four
  commands; the keyboard's media keys. Note the result in the commit body.
- [ ] **Step 8: Commit** `desktop, web: music with the window closed - the audio host tells the shell what plays, an icon in the notification area opens, plays, pauses, skips and quits, closing hides the window while audio plays`

---

# D4, shipping

### Task 10: The installer, the guard, the checks

**Files:**
- Create: `desktop/electron-builder.yml`, `desktop/assets/icon.ico`
- Modify: `desktop/package.json` (`electron-builder` in `devDependencies`, script
  `dist: "electron-builder --win nsis --x64"`), `desktop/src/main/scheme.js` (the shipped
  root in a packaged app is `process.resourcesPath/mission_control`),
  `engine/tests/test_client_modularity.py`, `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`

- [ ] **Step 1: Extend the guard, see it fail on a planted name.** In
  `generic_client_files()` add `desktop/src/**/*.js`, `desktop/src/**/*.cjs`; in
  `shared_files()` add `desktop/src/**/*.html`, `desktop/src/**/*.css`. Add a Satellite's name
  in a comment of `desktop/src/core/servers.js`, run
  `cd engine && .venv/Scripts/python -m unittest tests.test_client_modularity`: expected FAIL
  naming that file. Remove it: expected PASS.
- [ ] **Step 2: Write `electron-builder.yml`.** `appId: app.starcore.desktop`,
  `productName: StarCore`, `files: ["src/**", "assets/**", "package.json"]`,
  `extraResources: [{ from: "../mission_control", to: "mission_control", filter: ["**/*", "!tests/**"] }]`,
  `asar: true`, NSIS per-user without elevation, and the fuses: `runAsNode: false`,
  `enableNodeOptionsEnvironmentVariable: false`, `enableNodeCliInspectArguments: false`,
  `enableEmbeddedAsarIntegrityValidation: true`, `onlyLoadAppFromAsar: true`. Developer tools
  open only when the app is started with `--devtools`.
- [ ] **Step 3: Build** with `npm run dist` in `desktop/` (downloads the builder's tools; ask
  the owner first). Expected: `desktop/dist/StarCore Setup <version>.exe`. Install it, run
  `npm run e2e` against the installed executable (`STARCORE_DESKTOP_EXE` names it), check
  that `"<installed exe>" -e "process.exit(7)"` does not exit with 7 (the fuse), and that the
  running app listens on no port
  (`Get-NetTCPConnection -State Listen -OwningProcess <each of its process ids>` is empty).
  Before building, compare the pinned Electron with the latest stable and its advisories; if
  newer, move the pin and rerun the unit tests and `npm run e2e`.
- [ ] **Step 4: Add the checks** to the tables in `CLAUDE.md`, `AGENTS.md` and
  `CONTRIBUTING.md`: `node --test desktop/tests/*.test.mjs`; `cd desktop && npm run e2e`;
  `cd desktop && npm run dist`.
- [ ] **Step 5: Commit** `desktop: the Windows installer - Mission Control's files shipped as the fallback copy, Electron's fuses closed, the modularity guard covers the new folder`

### Task 11: The acceptance run, the frame measurements, the docs

**Files:**
- Create: `docs/reference/desktop.md`, `desktop/tests/e2e/frames.mjs`
- Modify: `docs/concepts/architecture.md`, `docs/project/roadmap.md`,
  `docs/project/remaining-work.md`, `docs/project/releasing.md`,
  `docs/reference/ui-contract.md`, `docs/project/desktop-design.md` (status), `CHANGELOG.md`,
  `CLAUDE.md`, `AGENTS.md`, `desktop/README.md`

- [ ] **Step 1: Run the spec's "What done looks like"** with the installed app against the
  isolated Engine, one line of result each: sign in; every shipped Satellite's interface opens;
  a video seeks; a download saves through the system's dialog (if `showSaveFilePicker` fails in
  the app, fix the permission or the fallback before going on); a file opens in its second
  window; a 2 GB upload; ten minutes of music with the window closed; an add-on with its own
  page module shows the notice; sign out.
- [ ] **Step 2: Measure frames.** `frames.mjs` records `requestAnimationFrame` intervals in the
  app window while it drives, on the isolated Engine: ten route changes between two Satellites,
  opening and closing the viewer five times, a ten-second scroll of a long grid. It prints, per
  scenario, the display's rate, the median interval, the 95th percentile, and the count of
  intervals over twice the median. Run the same recorder from Edge's console on the same
  display. Expected: the app's counts are not higher than Edge's. Write both tables into
  `docs/reference/desktop.md`, and each scenario where both drop frames into
  `docs/project/remaining-work.md` as follow-up work.
- [ ] **Step 3: Write `docs/reference/desktop.md`**: what the app is, how to run, test and
  build it, the relay's rules, the bridge's entries, the permissions allowed, the known limits
  (uploads do not use the system's proxy; the installer is unsigned; Windows only), the
  measurements.
- [ ] **Step 4: Update the other docs** listed above: the third client in the architecture and
  the roadmap; the installer's place in a release and "take the current stable Electron, check
  its advisories" in `releasing.md`; one line in `ui-contract.md` (the desktop app is the web
  renderer in a host, with the web's client capabilities); "no Satellite code with native
  reach" among `CLAUDE.md`'s and `AGENTS.md`'s architectural rules, and the desktop app in
  their current state; the design's status to **implemented**; the changelog.
- [ ] **Step 5: Commit** `docs: the desktop app - its reference, the acceptance run and the frame measurements, its place in the architecture, the roadmap and a release`

### Task 12: The security review

**Files:**
- Modify: `docs/project/desktop-design.md` (a "Security review" section), and whatever the
  review fixes

- [ ] **Step 1: Review the finished app against the design's security table**, one row at a
  time, reading the code and trying each attack from a hostile stand-in server: reach the
  bridge from a document under `/api/`, from a second window, from an iframe; make the relay
  talk to another origin (redirects, `//host` paths, a `Host` header, an absolute URL as the
  path); read the token (response headers, error text, the progress events, `tokens.json`);
  leave `starcore://app/`; run a module or a stylesheet from `/api/` (every JavaScript type,
  a missing type, a type in odd case); send malformed bridge messages (wrong types, huge
  strings, a flood of them); open `file:`, `ms-settings:` and other schemes through
  `window.open` and the browser button.
- [ ] **Step 2: Fix what is found**, each fix with a test in the suite that owns the rule.
- [ ] **Step 3: Write the section**: what was tried, what was found and fixed, what holds, what
  is accepted and why (a program running as the same user; an unsigned installer).
- [ ] **Step 4: Commit** `docs: the desktop app's security review - what was tried, what was fixed, what is accepted`
