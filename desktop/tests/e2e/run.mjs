// The shell's end-to-end run: starts the stand-in server, starts the app against it with a
// profile of its own, drives the window, and prints one line per check. Run with
// `npm run e2e` in desktop/. Exits non-zero when a check fails.

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { BrowserWindow, Tray, app, dialog, session, shell } from "electron";

import { TOKEN, startStandIn } from "./stand-in.mjs";

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "starcore-desktop-e2e-"));
app.setPath("userData", profile);

// What would reach outside the run is recorded instead: the native question, the system's
// browser. Windows open without taking the focus.
const asked = [];
dialog.showMessageBoxSync = (...args) => {
    asked.push(args.at(-1));
    return 0;
};
const external = [];
shell.openExternal = async (url) => {
    external.push(url);
};
BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive;
// what the notification area icon was given
const tooltips = [];
const menus = [];
const setToolTip = Tray.prototype.setToolTip;
Tray.prototype.setToolTip = function (text) {
    tooltips.push(text);
    return setToolTip.call(this, text);
};
const setContextMenu = Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu = function (menu) {
    menus.push(menu);
    return setContextMenu.call(this, menu);
};

// What a shortcut or a person's environment might carry to get past a certificate error: the
// shell obeys neither (check 18e).
app.commandLine.appendSwitch("ignore-certificate-errors");
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const standIn = startStandIn();
const origin = await standIn.start();
const record = standIn.record;

let finished = false;
let failures = 0;
app.on("will-quit", (event) => {
    if (!finished) event.preventDefault();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, test, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
        const value = await test();
        if (value) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await sleep(50);
    }
}

function equal(actual, expected, what) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

function truthy(value, what) {
    if (!value) throw new Error(what);
}

async function check(name, run, limit = 90000) {
    const started = Date.now();
    const took = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
    try {
        await Promise.race([run(), sleep(limit).then(() => { throw new Error(`no result after ${limit / 1000} s`); })]);
        console.log(`ok      ${name} (${took()})`);
    } catch (error) {
        failures += 1;
        console.log(`FAILED  ${name}: ${error?.message ?? error} (${took()})`);
    }
}

function finish() {
    finished = true;
    // the large files go now; the rest of the profile once the app has let go of it
    for (const name of fs.readdirSync(profile)) {
        if (!name.endsWith(".bin")) continue;
        try {
            fs.rmSync(path.join(profile, name), { force: true });
        } catch {
            // a file the page still holds (a file input): it goes with the profile below
        }
    }
    process.on("exit", () => {
        try {
            fs.rmSync(profile, { recursive: true, force: true });
        } catch {
            // still held by a process of the app that is closing: the system's temp folder keeps it
        }
    });
    console.log(failures === 0 ? "every check ok" : `${failures} check(s) FAILED`);
    app.exit(failures === 0 ? 0 : 1);
}

setTimeout(() => {
    console.log("FAILED  the run did not finish in 10 minutes");
    failures += 1;
    finish();
}, 600000).unref();

const APP_URL = "starcore://app/";
const windows = () => BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
const loaded = (window) => !window.webContents.isLoading() && window.webContents.getURL().startsWith(APP_URL);

try {
    await import("../../src/main/main.js");
} catch (error) {
    console.log(`FAILED  the app's main could not be loaded: ${error?.message ?? error}`);
    failures += 1;
    finish();
}
// The entry module must finish before the app is ready (a module is loaded asynchronously,
// and readiness waits for it), so the checks run from a function, not from the top level.
app.whenReady().then(run);

async function run() {

    const { openServersWindow } = await import("../../src/main/windows.js");
    const SERVERS_URL = "starcore://shell/servers.html";
    const serversWindow = () => until("the servers window",
        () => windows().find((window) => !window.webContents.isLoading() && window.webContents.getURL() === SERVERS_URL), 15000);
    const tokensOnDisk = () => fs.readFileSync(path.join(profile, "tokens.json"), "utf8");

    let win = null;
    let first = null;
    const js = (code, target = win) => target.webContents.executeJavaScript(code, true);

    await check("0. with no server known the servers page opens, refuses what is no address, and adds one", async () => {
        const page = await serversWindow();
        equal(windows().length, 1, "windows at the first start");
        equal(await js("[typeof window.starcoreShell, typeof window.starcoreHost]", page), ["object", "undefined"], "the page's bridge");
        equal(await js("window.starcoreShell.list()", page), { servers: [], active: null }, "the list at first");
        const refused = await js("window.starcoreShell.add('Bad', 'ftp://x')", page);
        equal([refused.ok, typeof refused.error], [false, "string"], "an address that is none");
        equal((await js("window.starcoreShell.list()", page)).servers.length, 0, "servers after the refusal");
        // through the page's own form and buttons, as a person would
        await js(`document.getElementById('name').value = 'Test';
            document.getElementById('address').value = '${origin}';
            document.getElementById('add').requestSubmit(); null`, page);
        await until("the server to show in the page", () => js("document.querySelectorAll('[data-server]').length === 1", page));
        const state = await js("window.starcoreShell.list()", page);
        equal([state.servers.length, state.servers[0].name, state.servers[0].origin, state.active === state.servers[0].id],
            [1, "Test", origin, true], "the list after adding");
        first = state.servers[0].id;
        equal(await js("document.querySelector('[data-server] .server-name').textContent", page), "Test", "the name shown");
        await js("document.querySelector('[data-server] [data-action=open]').click(); null", page);
        win = await until("the app window", () => windows().find(loaded), 15000);
        await until("the servers window to close", () => page.isDestroyed(), 3000);
    });
    if (!win) return finish();
    const ses = win.webContents.session;

    // The body the upload checks send, and what the server must find in it.
    const pattern = (bytes) => {
        const made = Buffer.alloc(bytes);
        for (let index = 0; index < bytes; index += 1) made[index] = index % 251;
        return made;
    };
    const sha = (bytes) => createHash("sha256").update(pattern(bytes)).digest("hex");
    const PATTERN = "(bytes) => { const made = new Uint8Array(bytes); for (let index = 0; index < bytes; index += 1) made[index] = index % 251; return made; }";

    // A file on disk, chosen in the page's file input the way a person would: the only kind of
    // body the engine below hands over piece by piece.
    const FILE_SIZE = 96 * 1024 * 1024;
    const filePath = path.join(profile, "upload.bin");
    const bigPath = path.join(profile, "big.bin");
    const emptyPath = path.join(profile, "empty.bin");
    // A file of any size made of the same pattern, written piece by piece; returns its digest.
    function writeFile(file, size) {
        const block = pattern(251 * 4096);
        const hash = createHash("sha256");
        const handle = fs.openSync(file, "w");
        try {
            for (let written = 0; written < size;) {
                const piece = block.subarray(0, Math.min(block.length, size - written));
                fs.writeSync(handle, piece);
                hash.update(piece);
                written += piece.length;
            }
        } finally {
            fs.closeSync(handle);
        }
        return hash.digest("hex");
    }
    function removeFile(file) {
        try {
            fs.rmSync(file, { force: true });
        } catch {
            // still held by the page's file input: removed with the profile
        }
    }
    async function chooseFile(file = filePath) {
        if (file === filePath) fs.writeFileSync(filePath, pattern(FILE_SIZE));
        const tools = win.webContents.debugger;
        tools.attach("1.3");
        try {
            const { root } = await tools.sendCommand("DOM.getDocument");
            const { nodeId } = await tools.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: "#file" });
            await tools.sendCommand("DOM.setFileInputFiles", { nodeId, files: [file] });
        } finally {
            tools.detach();
        }
    }
    const SEND_FILE = `(path, abortAfter) => new Promise((done) => {
        const file = document.getElementById('file').files[0];
        const request = new XMLHttpRequest();
        request.open('POST', path);
        request.setRequestHeader('X-StarCore-Body-Length', String(file.size));
        request.onload = () => done(JSON.parse(request.responseText));
        request.onerror = () => done('error');
        request.onabort = () => done('aborted');
        request.send(file);
        if (abortAfter) setTimeout(() => request.abort(), abortAfter);
    })`;

    await check("1. the page lives at starcore://app, a secure context, and is the server's", async () => {
        equal(await js("[location.origin, isSecureContext, window.standIn]"), ["starcore://app", true, true], "page");
        equal(await js("typeof window.starcoreShell"), "undefined", "the servers page's bridge, in the app window");
    });

    await check("2. sign-in: the token goes to the shell and never to the page", async () => {
        equal(await js("fetch('/api/ping').then((r) => r.status)"), 401, "ping before sign-in");
        const signIn = await js(`fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'tester', password: 'secret' }) })
            .then(async (r) => ({ status: r.status, headers: [...r.headers], body: await r.text() }))`);
        equal(signIn.status, 200, "sign-in status");
        const ping = await js("fetch('/api/ping').then(async (r) => ({ status: r.status, headers: [...r.headers], mark: r.headers.get('x-stand-in') }))");
        equal([ping.status, ping.mark], [200, "pong"], "ping after sign-in");
        const cookie = await js("(() => { try { return document.cookie; } catch (error) { return 'unreadable'; } })()");
        truthy(!JSON.stringify([signIn, ping, cookie]).includes(TOKEN), "the token is visible to the page");
        truthy(!JSON.stringify(signIn.headers).toLowerCase().includes("set-cookie"), "Set-Cookie reached the page");
        equal(record.signIns.length, 1, "sign-ins seen by the server");
        equal(record.signIns[0].fields, { username: "tester", password: "secret", device_name: "Desktop app" }, "sign-in body");
        equal(record.signIns[0].authorization, null, "Authorization on the sign-in request");
        const tokens = fs.readFileSync(path.join(profile, "tokens.json"), "utf8");
        truthy(tokens.includes(first), "no token kept for the server");
        truthy(!tokens.includes(TOKEN), "the token is on disk in plain text");
    });

    await check("3. the server only sees what the relay lets through", async () => {
        const seen = await js(`fetch('/api/echo?a=1', { headers: { Authorization: 'Bearer page', 'X-Custom': 'kept',
            'X-StarCore-Transfer': 'abcdefgh' } }).then((r) => r.json())`);
        equal(seen.headers.authorization, `Bearer ${TOKEN}`, "Authorization");
        equal(seen.headers["x-custom"], "kept", "a header of the page's own");
        for (const name of ["cookie", "origin", "referer", "x-starcore-transfer", "x-starcore-body-length"]) {
            equal(seen.headers[name], undefined, name);
        }
        await js("fetch('/api/set-cookie').then((r) => r.text())");
        await js("fetch('/api/ping').then((r) => r.text())");
        equal(record.cookiesSeen, 0, "requests that carried a cookie");
        equal((await ses.cookies.get({})).length, 0, "cookies kept by the partition");
        equal(await js("fetch('/ui/x.js', { method: 'POST', body: 'x' }).then((r) => r.status)"), 405, "POST to a static path");
    });

    await check("4. a redirect is followed on the server and nowhere else", async () => {
        equal(await js("fetch('/api/redirect-same').then(async (r) => [r.status, (await r.json()).ok])"), [200, true], "same server");
        equal(await js("fetch('/api/redirect-away').then((r) => r.status)"), 502, "another address");
        equal(await js("fetch('/api/redirect-same', { method: 'POST', body: 'x' }).then((r) => r.status)"), 502, "a request with a body");
    });

    await check("5. a packed file reaches the page whole", async () => {
        equal(await js("getComputedStyle(document.body).color"), "rgb(4, 5, 6)", "the style sheet's colour");
    });

    // The second time a file is asked, the network stack below has a copy and the server
    // answers "unchanged" (304) with no type of its own; the page must still get the copy's.
    await check("5a. a file the server answers as unchanged keeps its type, and a module of it still loads", async () => {
        const result = await js(`(async () => {
            const first = await fetch('/ui/justified.js?again');
            await first.text();
            const second = await fetch('/ui/justified.js?again');
            const text = await second.text();
            let imported = 'resolved';
            try { await import('/ui/justified.js?again'); } catch (error) { imported = String(error); }
            return [first.headers.get('content-type'), second.headers.get('content-type'), text.length > 0, imported];
        })()`);
        equal(result, ["text/javascript; charset=utf-8", "text/javascript; charset=utf-8", true, "resolved"], "the file asked again");
    });

    await check("6. nothing under /api/ runs as script or style", async () => {
        const result = await js(`(async () => {
            let imported = 'resolved';
            try { await import('/api/module.js'); } catch { imported = 'rejected'; }
            const tag = (element) => new Promise((done) => {
                element.onload = () => done('loaded');
                element.onerror = () => done('error');
                document.head.append(element);
            });
            const script = await tag(Object.assign(document.createElement('script'), { src: '/api/classic.js' }));
            await tag(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/api/style.css' }));
            const text = await fetch('/api/module.js').then((r) => r.text());
            const worker = await new Promise((done) => {
                const started = new Worker('/api/classic.js');
                started.onerror = () => done('error');
                setTimeout(() => done('started'), 1000);
            });
            return { imported, script, worker, outline: getComputedStyle(document.body).outlineWidth, ran: typeof window.ranFromApi,
                classic: typeof window.ranClassicFromApi, readable: text.includes('ranFromApi') };
        })()`);
        equal([result.imported, result.ran], ["rejected", "undefined"], "the module");
        equal([result.script, result.classic, result.worker], ["error", "undefined", "error"], "the classic script, as a tag and as a worker");
        truthy(result.outline !== "7px", "a style sheet from /api/ was applied");
        truthy(result.readable, "the file can no longer be read as text");
    });

    await check("7. media plays and seeks", async () => {
        const result = await js(`(async () => {
            const media = document.getElementById('media');
            media.muted = true;
            media.src = '/api/media.wav';
            await new Promise((done, fail) => {
                media.onloadedmetadata = done;
                media.onerror = () => fail(new Error('media error: ' + (media.error && media.error.message)));
            });
            const advanced = [];
            for (const part of [0.9, 0.1, 0.5]) {
                const seeked = new Promise((done) => media.addEventListener('seeked', done, { once: true }));
                media.currentTime = media.duration * part;
                await seeked;
                const at = media.currentTime;
                await media.play();
                await new Promise((done) => setTimeout(done, 600));
                advanced.push(Math.abs(at - media.duration * part) < 1 && media.currentTime > at);
                media.pause();
            }
            return { duration: Math.round(media.duration), advanced };
        })()`);
        equal(result, { duration: standIn.mediaSeconds, advanced: [true, true, true] }, "playback");
        const ranges = record.requests.filter((request) => request.path === "/api/media.wav" && request.headers.range);
        truthy(ranges.length > 0, "no range request reached the server");
    });

    await check("8. a gigabyte is read to the end as a stream", async () => {
        const result = await js(`(async () => {
            const started = performance.now();
            const reader = (await fetch('/api/stream?bytes=1073741824')).body.getReader();
            let total = 0;
            let first = null;
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (first === null) first = performance.now() - started;
                total += value.length;
            }
            return { total, first };
        })()`);
        equal(result.total, 1073741824, "bytes read");
        truthy(result.first < 1000, `the first chunk took ${Math.round(result.first)} ms`);
    });

    await check("9. a request the page abandons is abandoned on the server", async () => {
        await js(`(async () => {
            const control = new AbortController();
            const reader = (await fetch('/api/stream?bytes=8589934592', { signal: control.signal })).body.getReader();
            await reader.read();
            control.abort();
        })()`);
        await until("the server's stream to close", () => record.openStreams === 0, 3000);
    });

    await check("10. a body goes out with its length: small without one, any size with one", async () => {
        equal(await js(`fetch('/api/upload', { method: 'POST', body: new Uint8Array(2 * 1024 * 1024) }).then((r) => r.status)`), 413, "2 MB, no length");
        equal(await js(`fetch('/api/upload', { method: 'POST', body: (${PATTERN})(102400) }).then((r) => r.json())`),
            { bytes: 102400, sha256: sha(102400), contentType: null }, "100 KB, no length");
        equal(await js(`fetch('/api/upload', { method: 'POST', body: '' }).then((r) => r.json()).then((r) => r.bytes)`), 0, "an empty body");
        const size = 32 * 1024 * 1024;
        equal(await js(`fetch('/api/upload', { method: 'POST', body: new Blob([(${PATTERN})(${size})], { type: 'application/x-test' }),
            headers: { 'X-StarCore-Body-Length': '${size}' } }).then((r) => r.json())`),
        { bytes: size, sha256: sha(size), contentType: "application/x-test" }, "32 MB, declared");
        equal(await js(`fetch('/api/upload', { method: 'POST', body: new Blob([]), headers: { 'X-StarCore-Body-Length': '0' } }).then((r) => r.json()).then((r) => r.bytes)`), 0, "an empty file");
        const cutBefore = record.uploadsCutShort;
        equal(await js(`fetch('/api/upload', { method: 'POST', body: 'five!', headers: { 'X-StarCore-Body-Length': '10' } }).then((r) => r.status)`), 502, "shorter than declared");
        await until("the server's side of the short body to end", () => record.uploadsCutShort > cutBefore, 3000);
        equal(await js(`fetch('/api/upload', { method: 'POST', body: 'five!', headers: { 'X-StarCore-Body-Length': '2' } }).then((r) => r.status)`), 502, "longer than declared");
        equal(await js(`fetch('/api/upload', { method: 'POST', body: 'five!', headers: { 'X-StarCore-Body-Length': 'abc' } }).then((r) => r.status)`), 400, "a length that is no number");
        await chooseFile();
        const sent = await js(`(${SEND_FILE})('/api/upload')`);
        equal([sent.bytes, sent.sha256], [FILE_SIZE, sha(FILE_SIZE)], "a 96 MB file from disk, declared");
    });

    await check("11. an upload the page abandons is abandoned on the server", async () => {
        const before = record.uploadsCutShort;
        const outcome = await js(`(async () => {
            const control = new AbortController();
            const size = 64 * 1024 * 1024;
            const sending = fetch('/api/upload?slow=1', { method: 'POST', body: new Blob([new Uint8Array(size)]),
                headers: { 'X-StarCore-Body-Length': String(size) }, signal: control.signal }).then(() => 'answered', (error) => error.name);
            // late enough for the whole body to have reached the shell, long before the server has read it
            setTimeout(() => control.abort(), 1500);
            return sending;
        })()`);
        equal(outcome, "AbortError", "the page's request");
        await until("the server's upload to be cut short", () => record.uploadsCutShort > before, 5000);
        equal(await js(`(${SEND_FILE})('/api/upload?slow=1', 300)`), "aborted", "the page's request, a file from disk");
        await until("the server's second upload to be cut short", () => record.uploadsCutShort > before + 1, 5000);
    });


    await check("11a. the app page has the host's bridge, and nothing of the shell's", async () => {
        const about = await js("[window.starcoreHost.kind, window.starcoreHost.platform, window.starcoreHost.version, Object.keys(window.starcoreHost).sort()]");
        equal(about, ["desktop", process.platform, app.getVersion(),
            ["kind", "onPlaybackCommand", "onTransferProgress", "openInBrowser", "platform", "reportPlayback", "showServers", "version"]], "the bridge");
        equal(await js("[typeof window.require, typeof window.process, typeof window.starcoreShell]"), ["undefined", "undefined", "undefined"], "what the page reaches");
        equal(await js("window.starcoreHost.onTransferProgress('no spaces!', () => {}) instanceof Function"), true, "a bad id answers a no-op");
    });

    // The upload helper of the web client itself, as Mission Control calls it.
    const SEND_TRACKED = String.raw`(path, abortAt) => (async () => {
        const { sendTracked } = await import('/ui/transfers.js');
        const file = document.getElementById('file').files[0];
        const progressed = [];
        let cancel = null;
        const control = {
            progress: (sent, total) => {
                progressed.push([sent, total]);
                if (abortAt && sent >= total * abortAt && cancel) { const stop = cancel; cancel = null; stop(); }
            },
            onCancel: (fn) => { cancel = fn; },
        };
        try {
            const outcome = await sendTracked(path, file, control);
            return { outcome, progressed };
        } catch (error) {
            return { error: error.message, progressed };
        }
    })()`;

    await check("11b. two gigabytes go out through the web client's upload helper, memory flat, progress to the end", async () => {
        const size = 2147607105;
        const digest = writeFile(bigPath, size);
        await chooseFile(bigPath);
        let peak = 0;
        const sampler = setInterval(() => {
            const main = app.getAppMetrics().find((metric) => metric.type === "Browser");
            if (main) peak = Math.max(peak, main.memory.workingSetSize);
        }, 250);
        let result;
        try {
            result = await js(`(${SEND_TRACKED})('/api/upload')`);
        } finally {
            clearInterval(sampler);
        }
        equal([result.outcome?.status, result.outcome?.payload?.bytes, result.outcome?.payload?.sha256], [200, size, digest], "the server's copy");
        truthy(peak > 0 && peak < 400 * 1024, `the main process's working set reached ${Math.round(peak / 1024)} MB`);
        truthy(result.progressed.length >= 10, `only ${result.progressed.length} progress reports`);
        equal(result.progressed.at(-1), [size, size], "the last progress report");
        const rising = result.progressed.every(([sent], index) => index === 0 || sent >= result.progressed[index - 1][0]);
        truthy(rising, "progress went backwards");
        console.log(`        (peak working set ${Math.round(peak / 1024)} MB, ${result.progressed.length} progress reports)`);
        removeFile(bigPath);
    }, 240000);

    await check("11c. an empty file goes out; one abandoned halfway ends on the server, and its progress with it", async () => {
        fs.writeFileSync(emptyPath, "");
        await chooseFile(emptyPath);
        const empty = await js(`(${SEND_TRACKED})('/api/upload')`);
        equal([empty.outcome?.status, empty.outcome?.payload?.bytes], [200, 0], "an empty file");

        const size = 64 * 1024 * 1024;
        writeFile(bigPath, size);
        await chooseFile(bigPath);
        const sends = [];
        const send = win.webContents.send;
        win.webContents.send = function (channel, ...values) {
            if (channel === "host:transfer-progress") sends.push({ at: Date.now(), ...values[0] });
            return send.call(this, channel, ...values);
        };
        const before = record.uploadsCutShort;
        try {
            const result = await js(`(${SEND_TRACKED})('/api/upload?slow=1', 0.5)`);
            equal(result.error, "cancelled", "the helper's outcome");
            await until("the server's upload to be cut short", () => record.uploadsCutShort > before, 5000);
            await sleep(800);
        } finally {
            win.webContents.send = send;
        }
        truthy(sends.length > 0, "no progress was sent at all");
        equal(sends.filter((sent) => sent.at > record.cutAt).length, 0, "progress sent after the server's side ended");
        truthy(sends.every((sent) => sent.sent < size), "the progress of an abandoned upload reached its end");
        removeFile(bigPath);
    });

    await check("12. the app window never leaves the app page", async () => {
        await js("location.href = '/api/doc.html'; null");
        await sleep(700);
        equal([win.webContents.getURL(), await js("window.standIn")], [APP_URL, true], "after a navigation to a file");
        await js("location.href = 'https://example.invalid/'; null");
        await sleep(500);
        equal(win.webContents.getURL(), APP_URL, "after a navigation to another site");
    });

    await check("12a. a reload brings the app window back to the app page, whatever address the page gave itself", async () => {
        await js("history.pushState(null, '', '/api/doc.html'); null");
        equal(win.webContents.getURL(), "starcore://app/api/doc.html", "the address the page gave itself");
        win.webContents.sendInputEvent({ type: "keyDown", keyCode: "F5" });
        await sleep(500);
        await until("the reload", () => !win.webContents.isLoading(), 15000);
        equal(win.webContents.getURL(), APP_URL, "the address after F5");
        equal(await js("[window.standIn, typeof window.starcoreHost]"), [true, "object"], "the page after F5");
    });

    await check("13. a file opens in a second window that has no bridge and goes nowhere", async () => {
        const before = windows().length;
        await js("window.open('/api/doc.html'); null");
        const second = await until("the second window", () => windows().find((window) => window !== win && loaded(window)));
        equal(second.webContents.getURL(), "starcore://app/api/doc.html", "its address");
        equal(second.webContents.session === ses, true, "same partition");
        // an active document is sandboxed: its own script did not run, and none can be run in it
        equal(await js("document.title", second).catch(() => "no script runs here"), "no script runs here", "script in a sandboxed document");
        equal(await second.webContents.executeJavaScriptInIsolatedWorld(7, [{ code: "document.title" }]), "doc", "the document's title");
        second.destroy();

        // a file that is no active document: script runs there, and finds no bridge and no way out
        await js("window.open('/api/echo'); null");
        const third = await until("the third window", () => windows().find((window) => window !== win && loaded(window)));
        equal(await js("[typeof window.starcoreHost, typeof window.starcoreShell, window.opener, location.pathname]", third),
            ["undefined", "undefined", null, "/api/echo"], "inside a file window");
        await js("location.href = 'starcore://app/'; null", third).catch(() => {});
        await sleep(500);
        equal(third.webContents.getURL(), "starcore://app/api/echo", "after it tried to navigate");
        await js("window.open('/api/doc.html'); null", third).catch(() => {});
        await sleep(300);
        equal(windows().length, before + 1, "windows after a file window tried to open one");
        third.destroy();
    });

    await check("13a. the app's address answers the app's own documents, not what is framed or opened beside them", async () => {
        const before = record.requests.length;
        // a page of another origin, framed in the app page: it asks for /api/ in every way it can
        const told = await js(`new Promise((done) => {
            addEventListener('message', (event) => { if (event.data && event.data.outside) done(event.data.outside); });
            document.body.append(Object.assign(document.createElement('iframe'), { id: 'outside',
                src: '${origin}/outside.html?target=' + encodeURIComponent('starcore://app/api/echo') }));
            setTimeout(() => done('no word from the framed page'), 8000);
        })`);
        await sleep(800);
        await js("document.getElementById('outside').remove(); null");
        // a document of the server that could run script is sandboxed: what it loads is not the app's own either
        const inside = (mark) => `<!doctype html><title>s</title><img src="/api/ping?from=${mark}-image"><iframe src="/api/echo?from=${mark}-frame"></iframe>`;
        const address = (mark) => `/api/typed?type=text/html&body=${encodeURIComponent(inside(mark))}`;
        await js(`window.open(${JSON.stringify(address("opened"))}); null`);
        const second = await until("the file window", () => windows().find((window) => window !== win && loaded(window)));
        await js(`new Promise((done) => {
            document.body.append(Object.assign(document.createElement('iframe'), { id: 'inside', onload: done, src: ${JSON.stringify(address("framed"))} }));
        })`);
        await sleep(800);
        second.destroy();
        await js("document.getElementById('inside').remove(); null");
        const reached = record.requests.slice(before).filter((request) => request.search.includes("from="))
            .map((request) => `${request.method} ${request.path}${request.search} ${request.authorization === null ? "without" : "with"} the session`);
        equal(reached, [], "requests of other documents that reached the server");
        equal(told, { get: "refused: TypeError", post: "refused: TypeError", read: "refused: TypeError", image: "error" }, "what the framed page was told");
        equal(await js("fetch('/api/echo', { method: 'POST', body: 'x' }).then((r) => r.status)"), 200, "the app page's own request");
    });

    await check("13b. a file window's document is asked with the session, and closing the window ends it on the server", async () => {
        const before = record.openStreams;
        await js("window.open('/api/drip'); null");
        await until("the server's stream", () => record.openStreams === before + 1, 5000);
        equal(record.requests.findLast((request) => request.path === "/api/drip").authorization, `Bearer ${TOKEN}`, "the session on the document's request");
        const second = windows().find((window) => window !== win);
        truthy(second, "no file window");
        try {
            await until("the document to show", () => second.webContents.getURL() === "starcore://app/api/drip", 5000);
            // the document never ends, so it is asked through its frame, which does not wait for the load
            equal(await second.webContents.mainFrame.executeJavaScript("[typeof window.starcoreHost, location.pathname]"),
                ["undefined", "/api/drip"], "inside the file window");
        } finally {
            second.destroy();
        }
        await until("the server's stream to close", () => record.openStreams === before, 3000);
    });

    await check("14. a link to another site goes to the system's browser, the rest nowhere", async () => {
        const before = windows().length;
        await js("window.open('https://example.invalid/page'); window.open('file:///C:/Windows/win.ini'); window.open('starcore://shell/servers.html'); null");
        await sleep(500);
        equal(windows().length, before, "windows");
        equal(external, ["https://example.invalid/page"], "handed to the system's browser");
    });

    await check("15. a download saves where it is told, from either window, and ends on the server when cancelled", async () => {
        const saved = [];
        ses.on("will-download", (_event, item) => {
            const file = path.join(profile, `saved-${saved.length}.bin`);
            item.setSavePath(file);
            const entry = { file, state: null, item };
            saved.push(entry);
            item.once("done", (_done, state) => { entry.state = state; });
        });
        await js("Object.assign(document.createElement('a'), { href: '/api/download.bin', download: '' }).click(); null");
        await until("the first download", () => saved[0]?.state, 15000);
        equal([saved[0].state, fs.statSync(saved[0].file).size], ["completed", 5 * 1024 * 1024], "from the app window");
        equal(win.webContents.getURL(), APP_URL, "the app window's address");
        const before = windows().length;
        await js("window.open('/api/download.bin'); null");
        await until("the second download", () => saved[1]?.state, 15000);
        equal([saved[1].state, fs.statSync(saved[1].file).size], ["completed", 5 * 1024 * 1024], "from a file window");
        await until("the file window to close itself", () => windows().length === before, 3000);
        // a download the person cancels ends on the server too
        const open = record.openStreams;
        await js("Object.assign(document.createElement('a'), { href: '/api/stream?bytes=8589934592', download: '' }).click(); null");
        await until("the third download", () => saved[2]?.item && record.openStreams === open + 1, 15000);
        saved[2].item.cancel();
        await until("the server's stream to close", () => record.openStreams === open, 5000);
        equal(await until("the third download to end", () => saved[2].state, 5000), "cancelled", "the cancelled download");
    });

    await check("16. a window the shell did not open is closed", async () => {
        const stray = new BrowserWindow({ show: false });
        stray.loadURL("data:text/html,stray").catch(() => {});
        await until("the stray window to be closed", () => stray.isDestroyed(), 3000);
        win.webContents.openDevTools({ mode: "detach", activate: false });
        await until("the developer tools", () => win.webContents.isDevToolsOpened(), 5000);
        await sleep(500);
        truthy(win.webContents.isDevToolsOpened(), "the developer tools were closed by the guard");
        win.webContents.closeDevTools();
    });

    await check("17. the server goes away: the shipped page shows; it returns: the server's page is back", async () => {
        await standIn.stop();
        win.webContents.reload();
        await sleep(300);
        await until("the reload", () => loaded(win), 15000);
        equal(await js("[typeof window.standIn, !!document.querySelector('script[src$=\"app.js\"]'), location.href]"),
            ["undefined", true, APP_URL], "the shipped page");
        equal(await js("fetch('/api/ping').then((r) => r.status)"), 502, "a request while the server is away");
        await standIn.start();
        await until("the server's page", async () => loaded(win) && (await js("window.standIn === true").catch(() => false)), 12000);
        equal(await js("fetch('/api/ping').then((r) => r.status)"), 200, "the session after the server returned");
    });

    await check("18a. a second server gets its own window, storage and session, and never the first one's token", async () => {
        const other = startStandIn({ token: "second-token" });
        const otherOrigin = await other.start();
        try {
            await js("localStorage.setItem('mark', 'first'); null");
            openServersWindow();
            let page = await serversWindow();
            await js(`document.getElementById('name').value = 'Second';
                document.getElementById('address').value = '${otherOrigin}';
                document.getElementById('add').requestSubmit(); null`, page);
            await until("both servers to show in the page", () => js("document.querySelectorAll('[data-server]').length === 2", page));
            const listed = await js("window.starcoreShell.list()", page);
            const added = listed.servers.find((server) => server.name === "Second");
            equal([listed.active, added?.origin], [first, otherOrigin], "the list after adding another");
            equal((await js(`window.starcoreShell.add('Again', '${otherOrigin}/')`, page)).ok, false, "adding the same server twice");
            const firstWindow = win;
            js(`window.starcoreShell.open('${added.id}')`, page).catch(() => {});
            win = await until("the second server's window", () => windows().find((window) => window !== firstWindow && loaded(window)), 15000);
            await until("the first server's window to close", () => firstWindow.isDestroyed(), 3000);
            await until("the servers window to close", () => page.isDestroyed(), 3000);
            equal(win.webContents.session === ses, false, "a partition of its own");
            equal(await js("[window.standIn, localStorage.getItem('mark')]"), [true, null], "the second server's page and storage");
            equal(await js("fetch('/api/ping').then((r) => r.status)"), 401, "ping before sign-in on the second server");
            equal(await js("fetch('/api/auth/login', { method: 'POST', body: '{}' }).then((r) => r.status)"), 200, "sign-in on the second server");
            equal(await js("fetch('/api/ping').then((r) => r.status)"), 200, "ping after sign-in on the second server");
            truthy(other.record.requests.length > 0, "nothing reached the second server");
            truthy(!JSON.stringify(other.record.requests).includes(TOKEN), "the first server's token reached the second server");
            truthy(!JSON.stringify(record.requests).includes("second-token"), "the second server's token reached the first server");
            truthy(tokensOnDisk().includes(first) && tokensOnDisk().includes(added.id), "a token for each server on disk");

            // removing the server shown closes its window and forgets its session
            openServersWindow();
            page = await serversWindow();
            const secondWindow = win;
            equal((await js(`window.starcoreShell.remove('${added.id}')`, page)).ok, true, "removing the second server");
            await until("the second server's window to close", () => secondWindow.isDestroyed(), 3000);
            truthy(!tokensOnDisk().includes(added.id), "the removed server's token is still on disk");
            const left = await js("window.starcoreShell.list()", page);
            equal([left.servers.length, left.active], [1, first], "the list after removing");
            equal((await js("window.starcoreShell.remove('nobody')", page)).ok, false, "removing a server that is not there");

            // back to the first server: its session and storage are still there
            js(`window.starcoreShell.open('${first}')`, page).catch(() => {});
            win = await until("the first server's window again", () => windows().find((window) => loaded(window)), 15000);
            await until("the servers window to close", () => page.isDestroyed(), 3000);
            equal(win.webContents.session === ses, true, "the first server's partition");
            equal(await js("fetch('/api/ping').then((r) => r.status)"), 200, "the first server's session");
            equal(await js("localStorage.getItem('mark')"), "first", "the first server's storage");
        } finally {
            await other.stop().catch(() => {});
        }
    });

    await check("18b. in the app a Satellite's own page is a notice, its button opens the browser, the top bar opens the servers page", async () => {
        const web = startStandIn({ webClient: true });
        const webOrigin = await web.start();
        const firstWindow = win;
        let added = null;
        try {
            openServersWindow();
            let page = await serversWindow();
            added = await js(`window.starcoreShell.add('Web client', '${webOrigin}')`, page);
            equal(added.ok, true, "adding the web client's server");
            js(`window.starcoreShell.open('${added.id}')`, page).catch(() => {});
            win = await until("the web client's window", () => windows().find((window) => window !== firstWindow && loaded(window)), 15000);
            await until("the web client to start", () => js("document.querySelectorAll('#satellite-nav [data-satellite]').length > 0").catch(() => false), 15000);
            await js("location.hash = '#/satellite/Own'; null");
            await until("the notice", () => js("Boolean(document.querySelector('.host-notice'))"), 10000);
            equal(await js("[...document.querySelectorAll('.host-notice h2, .host-notice p, .host-notice button')].map((node) => node.textContent)"),
                ["Not available in the desktop app",
                    "This Satellite brings its own page, which the desktop app does not run. Open StarCore in your browser to use it.",
                    "Open in browser"], "the notice");
            await sleep(500);
            equal(await js("typeof window.ownPageRan"), "undefined", "the Satellite's own module ran");
            equal(web.record.requests.filter((request) => request.path.includes("/assets/")).length, 0, "requests for the Satellite's own files");
            equal(await js("document.getElementById('satellite-classic-button').hidden"), true, "the developer toggle");

            external.length = 0;
            await js("document.querySelector('.host-notice button').click(); null");
            await until("the system's browser", () => external.length === 1, 3000);
            equal(external[0], `${webOrigin}/#/satellite/Own`, "the address handed to the browser");
            await sleep(2100);
            await js("window.starcoreHost.openInBrowser('https://elsewhere.test'); null");
            await sleep(400);
            equal(external.length, 1, "an address given instead of a route");

            const servers = await js("[...document.querySelectorAll('#topbar-extras button')].filter((button) => button.title === 'Servers').length");
            equal(servers, 1, "the top bar's servers button");
            await js("[...document.querySelectorAll('#topbar-extras button')].find((button) => button.title === 'Servers').click(); null");
            page = await serversWindow();
            const webWindow = win;
            js(`window.starcoreShell.open('${first}')`, page).catch(() => {});
            win = await until("the first server's window again", () => windows().find((window) => window !== webWindow && loaded(window)), 15000);
            await until("the servers window to close", () => page.isDestroyed(), 3000);
            equal(await js("window.standIn"), true, "back on the first server");
        } finally {
            if (added?.ok) {
                openServersWindow();
                const page = await serversWindow();
                await js(`window.starcoreShell.remove('${added.id}')`, page);
                if (win.isDestroyed()) {
                    // the check stopped on the removed server's window: back to the first server
                    js(`window.starcoreShell.open('${first}')`, page).catch(() => {});
                    win = await until("the first server's window", () => windows().find(loaded), 15000);
                }
                if (!page.isDestroyed()) page.destroy();
            }
            await web.stop().catch(() => {});
        }
    });

    await check("18e. a certificate the system does not know is an error on every path, whatever a switch or the environment says", async () => {
        const { selfSigned } = await import("./certificate.mjs");
        const secure = startStandIn({ token: "secure-token", secure: selfSigned() });
        const secureOrigin = await secure.start();
        const firstWindow = win;
        let added = null;
        try {
            openServersWindow();
            let page = await serversWindow();
            added = await js(`window.starcoreShell.add('Secure', '${secureOrigin}')`, page);
            equal(added.ok, true, "adding the https server");
            js(`window.starcoreShell.open('${added.id}')`, page).catch(() => {});
            win = await until("the https server's window", () => windows().find((window) => window !== firstWindow && loaded(window)), 20000);
            equal(await js("[typeof window.standIn, !!document.querySelector('script[src$=\"app.js\"]')]"), ["undefined", true], "the page shown is the shipped copy");
            equal(await js("fetch('/api/ping').then((r) => r.status)"), 502, "a request without a body");
            equal(await js("fetch('/api/auth/login', { method: 'POST', body: '{}' }).then((r) => r.status)"), 502, "a request with a body");
            equal(secure.record.requests.map((request) => `${request.method} ${request.path}`), [], "requests that reached the server");
            openServersWindow();
            page = await serversWindow();
            const secureWindow = win;
            js(`window.starcoreShell.open('${first}')`, page).catch(() => {});
            win = await until("the first server's window again", () => windows().find((window) => window !== secureWindow && loaded(window)), 15000);
            await until("the servers window to close", () => page.isDestroyed(), 3000);
            equal(await js("window.standIn"), true, "back on the first server");
        } finally {
            if (added?.ok) {
                openServersWindow();
                const page = await serversWindow();
                await js(`window.starcoreShell.remove('${added.id}')`, page);
                if (win.isDestroyed()) {
                    js(`window.starcoreShell.open('${first}')`, page).catch(() => {});
                    win = await until("the first server's window", () => windows().find(loaded), 15000);
                }
                if (!page.isDestroyed()) page.destroy();
            }
            await secure.stop().catch(() => {});
        }
    });

    await check("18c. music goes on with the window closed; the icon shows what plays and controls it", async () => {
        // the page plays the stand-in's silent audio and reports it, as the web client's audio host does
        await js(`(async () => {
            const audio = new Audio('/api/media.wav');
            window.e2eAudio = audio;
            window.e2eTicks = 0;
            setInterval(() => { window.e2eTicks += 1; }, 100);
            const report = (state) => window.starcoreHost.reportPlayback({ state, title: 'Silence & Co\\nTwo', artist: 'Nobody' });
            audio.addEventListener('play', () => report('playing'));
            audio.addEventListener('pause', () => report('paused'));
            window.starcoreHost.onPlaybackCommand((command) => {
                if (command === 'toggle') {
                    if (audio.paused) audio.play(); else audio.pause();
                }
            });
            try { await audio.play(); } catch (error) { return 'play failed: ' + error.message; }
            return 'playing';
        })()`).then((outcome) => equal(outcome, 'playing', 'the audio'));
        await until("the icon's tooltip", () => tooltips.at(-1) === "Silence & Co Two - Nobody", 3000);
        equal(menus.at(-1).items.filter((item) => item.type !== "separator").map((item) => [item.label, item.enabled]),
            [["Open StarCore", true], ["Pause", true], ["Next", true], ["Previous", true], ["Servers", true], ["Quit", true]], "the icon's menu");

        let quitAsked = false;
        const onQuit = () => { quitAsked = true; };
        app.once("before-quit", onQuit);
        win.close();
        await sleep(300);
        truthy(!win.isDestroyed() && !win.isVisible(), "the window is not hidden after closing");
        const start = await js("[window.e2eAudio.currentTime, window.e2eTicks]");
        await sleep(5000);
        const end = await js("[window.e2eAudio.currentTime, window.e2eTicks, window.e2eAudio.paused]");
        app.off("before-quit", onQuit);
        truthy(!quitAsked, "the app began to quit");
        const played = end[0] - start[0];
        truthy(Math.abs(played - 5) <= 0.5, `the audio advanced ${played.toFixed(2)} s in 5 s`);
        truthy(end[1] - start[1] >= 40, `a 100 ms timer fired ${end[1] - start[1]} times in 5 s`);
        equal(end[2], false, "the audio is paused");

        menus.at(-1).items.find((item) => item.label === "Pause").click();
        await until("the page to pause", () => js("window.e2eAudio.paused"), 3000);
        await until("the menu to offer Play", () => menus.at(-1).items.some((item) => item.label === "Play"), 3000);
        menus.at(-1).items.find((item) => item.label === "Open StarCore").click();
        await until("the window to show", () => win.isVisible(), 3000);
    });

    await check("18d. a hostile page reaches nothing it should not", async () => {
        // documents under /api/, whatever type they claim, never run script with the page's origin
        for (const type of ["text/html", "text/plain, text/html", "TEXT/HTML", "", "multipart/x-mixed-replace; boundary=x", "image/svg+xml"]) {
            const before = windows().length;
            await js(`window.open('/api/typed?type=${encodeURIComponent(type)}'); null`);
            // a type the engine below does not show is saved instead, and its window closes itself
            const opened = await until("the file window", () => windows().find((window) => window !== win && !window.webContents.isLoading()), 3000)
                .catch(() => null);
            if (!opened) continue;
            await sleep(300);
            if (opened.isDestroyed()) continue;
            const ran = await js("[document.title, window.ranTyped === true, typeof window.starcoreHost]", opened).catch(() => "no script runs here");
            truthy(ran === "no script runs here" || (ran[1] === false && ran[2] === "undefined"), `script ran for type "${type}": ${JSON.stringify(ran)}`);
            opened.destroy();
            await until("the file window to go", () => windows().length === before, 3000);
        }
        // an iframe of a document under /api/ is sandboxed: it cannot reach the page or its bridge
        const framed = await js(`new Promise((done) => {
            const frame = document.createElement('iframe');
            frame.src = '/api/typed?type=text/html';
            frame.onload = () => {
                let reach;
                try { reach = typeof frame.contentWindow.parent.starcoreHost + '/' + frame.contentDocument; } catch (error) { reach = 'blocked'; }
                frame.remove();
                done(reach);
            };
            document.body.append(frame);
        })`);
        truthy(framed === "blocked" || framed.endsWith("/null"), `the framed document was reachable: ${framed}`);
        // the relay never asks another address, whatever the path looks like
        const before = record.requests.length;
        const tries = await js(`Promise.all(['//example.invalid/api/ping', '/api/..%2f..%2fapp.js', 'starcore://elsewhere/api/ping',
            '/api/ping?x=1#y', 'starcore://shell/servers.html'].map((path) => fetch(path).then((r) => r.status, () => 'refused')))`);
        truthy(tries.every((status) => status === "refused" || status === 404 || status === 400 || status === 401 || status === 200), `odd paths: ${tries}`);
        truthy(record.requests.slice(before).every((request) => !request.path.includes("example.invalid")), "a request went elsewhere");
        // malformed and repeated bridge calls: dropped, and the app keeps answering
        const externalBefore = external.length;
        await js(`(() => {
            const host = window.starcoreHost;
            for (const value of [5, null, 'playing', { state: {} }, { state: 'playing', title: 'x'.repeat(100000) }]) host.reportPlayback(value);
            for (const route of [{}, 'javascript:alert(1)', 'ms-settings:', 'file:///C:/', '#/a'.repeat(200), 'https://elsewhere.test/']) host.openInBrowser(route);
            host.onTransferProgress(null, null);
            host.onPlaybackCommand('not a function');
            for (let index = 0; index < 3000; index += 1) host.reportPlayback({ state: index % 2 ? 'playing' : 'paused', title: 'flood', artist: '' });
            for (let index = 0; index < 50; index += 1) host.showServers();
            for (let index = 0; index < 20; index += 1) window.open('https://example.invalid/flood/' + index);
            window.open('ms-settings:');
            host.reportPlayback({ state: 'none' });
        })(); null`);
        const started = Date.now();
        equal(await js("1 + 1"), 2, "the page after the flood");
        truthy(Date.now() - started < 3000, "the app was slow to answer after the flood");
        await sleep(500);
        equal(external.slice(externalBefore), ["https://example.invalid/flood/0"], "what reached the system's browser");
        const shells = windows().filter((window) => window.webContents.getURL().startsWith("starcore://shell/"));
        equal(shells.length, 1, "servers windows after fifty asks");
        for (const window of shells) window.destroy();
        truthy(tooltips.every((tooltip) => tooltip.length <= 127), "a tooltip over the system's limit");
        // file windows: as many as a person would open, not as many as a page can ask for
        const beforeFiles = windows().length;
        await js("for (let index = 0; index < 30; index += 1) window.open('/api/echo?n=' + index); null");
        await sleep(2500);
        const files = windows().filter((window) => window !== win);
        const opened = windows().length - beforeFiles;
        for (const window of files) window.destroy();
        equal(opened, 8, "file windows after thirty asks");
        // downloads the page starts each ask where to save in a dialog of the system's: three wait at most.
        // Stand-ins for the engine's download items, so that no dialog opens here.
        const waiting = () => Object.assign(new EventEmitter(), { state: "progressing", getState() { return this.state; }, getSavePath: () => "", setSavePath() {} });
        const offer = (item) => {
            let refused = false;
            ses.emit("will-download", { preventDefault: () => { refused = true; } }, item, win.webContents);
            return refused;
        };
        const items = Array.from({ length: 6 }, waiting);
        equal(items.map(offer), [false, false, false, true, true, true], "downloads refused while three wait for their place");
        for (const item of items) {
            item.state = "cancelled";
            item.emit("done", {}, "cancelled");
        }
        const later = waiting();
        equal(offer(later), false, "a download once the others have their answer");
        later.state = "cancelled";
        later.emit("done", {}, "cancelled");
    });

    await check("18. sign-out forgets the token", async () => {
        equal(await js("fetch('/api/auth/logout', { method: 'POST' }).then((r) => r.status)"), 200, "sign-out");
        equal(await js("fetch('/api/ping').then((r) => r.status)"), 401, "ping after sign-out");
        truthy(!tokensOnDisk().includes(first), "a token is still kept");
    });

    await check("19. closing while the page holds the window asks first", async () => {
        await js("window.addEventListener('beforeunload', (event) => { event.preventDefault(); event.returnValue = ''; }); null");
        let quitAsked = false;
        app.once("before-quit", () => { quitAsked = true; });
        win.close();
        await until("the window to close", () => win.isDestroyed(), 5000);
        equal(asked.length, 1, "questions asked");
        equal(asked[0].message, "Transfers are running. Close anyway?", "the question");
        await until("the app to quit, nothing playing", () => quitAsked, 3000);
    });

    await standIn.stop().catch(() => {});
    finish();
}
