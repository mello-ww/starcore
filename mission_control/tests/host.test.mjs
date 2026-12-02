// The host (a native shell that shows Mission Control, found through window.starcoreHost):
// what the web client asks of it, and that everything stays inert in a browser.
import assert from "node:assert/strict";
import test from "node:test";

import {
    host,
    newTransferId,
    onPlaybackCommand,
    onTransferProgress,
    openInBrowser,
    reportPlayback,
    showServers,
    uploadHeaders,
} from "../ui/host.js";
import { sendTracked } from "../ui/transfers.js";

// A fake XMLHttpRequest: records the headers it was given and what it was sent, never fires
// upload progress (a host's scheme does not), and answers once `answer()` is called.
function fakeRequestClass(log) {
    return class {
        constructor() {
            this.headers = {};
            this.upload = {};
            this.status = 0;
            this.responseText = "";
            log.request = this;
        }

        open(method, url) {
            this.method = method;
            this.url = url;
        }

        setRequestHeader(name, value) {
            this.headers[name] = value;
        }

        send(body) {
            this.body = body;
            log.sent?.();
        }

        abort() {
            this.onabort?.();
        }

        answer(status, payload) {
            this.status = status;
            this.responseText = JSON.stringify(payload);
            this.onload?.();
        }
    };
}

// A fake host that hands progress to whoever subscribed, and counts subscriptions.
function fakeHost() {
    const listeners = new Map();
    return {
        kind: "desktop",
        listeners,
        onTransferProgress(id, listener) {
            listeners.set(id, listener);
            return () => listeners.delete(id);
        },
        deliver(id, sent, total) {
            listeners.get(id)?.({ sent, total });
        },
    };
}

function controlLog() {
    const control = { progressed: [], cancel: null };
    control.progress = (sent, total) => control.progressed.push([sent, total]);
    control.onCancel = (fn) => {
        control.cancel = fn;
    };
    return control;
}

// Sends `file` through sendTracked with a fake host that delivers `events` once the body
// went out, then answers 200.
async function sendThroughFakeHost(file, events) {
    const shell = fakeHost();
    const win = { starcoreHost: shell };
    const log = {};
    const control = controlLog();
    log.sent = () => {
        const id = log.request.headers["X-StarCore-Transfer"];
        for (const [sent, total] of events) shell.deliver(id, sent, total);
        log.request.answer(200, { ok: true });
    };
    const outcome = await sendTracked("/api/x", file, control, { win, Request: fakeRequestClass(log) });
    return { sent: log.request.headers, progressed: control.progressed, outcome, shell };
}

test("in a browser the host is absent and everything is inert", () => {
    const win = {};
    assert.equal(host(win), null);
    assert.deepEqual(uploadHeaders({ size: 5 }, "abcdefgh", win), {});
    assert.equal(typeof onTransferProgress("abcdefgh", () => {}, win), "function");
    assert.equal(typeof onPlaybackCommand(() => {}, win), "function");
    reportPlayback({ state: "playing", title: "t", artist: "a" }, win);
    showServers(win);
    openInBrowser("#/", win);
});

test("in the app an upload declares its length and its id", () => {
    const win = { starcoreHost: { kind: "desktop" } };
    assert.deepEqual(uploadHeaders({ size: 2147607105 }, "abcdefgh", win),
        { "X-StarCore-Body-Length": "2147607105", "X-StarCore-Transfer": "abcdefgh" });
    assert.deepEqual(uploadHeaders({ size: 0 }, "abcdefgh", win),
        { "X-StarCore-Body-Length": "0", "X-StarCore-Transfer": "abcdefgh" });
    assert.match(newTransferId(), /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(newTransferId(), newTransferId());
});

test("a transfer id comes from the random source given", () => {
    const zeros = { getRandomValues: (bytes) => bytes.fill(0) };
    assert.equal(newTransferId(zeros), "AAAAAAAAAAAAAAAAAAAAAA");
    const high = { getRandomValues: (bytes) => bytes.fill(255) };
    assert.match(newTransferId(high), /^[_-]+[A-Za-z0-9_-]*$/);
});

test("an object that is not a host is ignored", () => {
    assert.equal(host({ starcoreHost: { kind: "" } }), null);
    assert.equal(host({ starcoreHost: "desktop" }), null);
    assert.equal(host({ starcoreHost: null }), null);
    assert.equal(host({ starcoreHost: { kind: 7 } }), null);
    assert.deepEqual(uploadHeaders({ size: 5 }, "abcdefgh", { starcoreHost: { kind: "" } }), {});
});

test("a host's calls are passed on, and what it lacks is skipped", () => {
    const calls = [];
    const win = {
        starcoreHost: {
            kind: "desktop",
            reportPlayback: (report) => calls.push(["playback", report]),
            onPlaybackCommand: (listener) => {
                calls.push(["subscribe"]);
                listener("toggle");
                return () => calls.push(["unsubscribe"]);
            },
            showServers: () => calls.push(["servers"]),
            openInBrowser: (route) => calls.push(["browser", route]),
        },
    };
    reportPlayback({ state: "paused", title: "t", artist: "a" }, win);
    const heard = [];
    const stop = onPlaybackCommand((command) => heard.push(command), win);
    stop();
    showServers(win);
    openInBrowser("#/satellites", win);
    assert.deepEqual(heard, ["toggle"]);
    assert.deepEqual(calls, [["playback", { state: "paused", title: "t", artist: "a" }], ["subscribe"], ["unsubscribe"],
        ["servers"], ["browser", "#/satellites"]]);
    const bare = { starcoreHost: { kind: "desktop" } };
    reportPlayback({ state: "none" }, bare);
    assert.equal(typeof onPlaybackCommand(() => {}, bare), "function");
    assert.equal(typeof onTransferProgress("abcdefgh", () => {}, bare), "function");
    showServers(bare);
    openInBrowser("#/", bare);
});

test("sendTracked takes its progress from the host when there is one", async () => {
    const { sent, progressed, outcome, shell } = await sendThroughFakeHost({ size: 10 }, [[4, 10], [10, 10]]);
    assert.equal(sent["X-StarCore-Body-Length"], "10");
    assert.match(sent["X-StarCore-Transfer"], /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(progressed, [[4, 10], [10, 10]]);
    assert.deepEqual(outcome, { status: 200, payload: { ok: true } });
    assert.equal(shell.listeners.size, 0);
});

test("a cancelled upload stops listening to the host", async () => {
    const shell = fakeHost();
    const log = {};
    const control = controlLog();
    const sending = sendTracked("/api/x", { size: 10 }, control, { win: { starcoreHost: shell }, Request: fakeRequestClass(log) });
    const id = log.request.headers["X-StarCore-Transfer"];
    shell.deliver(id, 3, 10);
    control.cancel();
    await assert.rejects(sending, /cancelled/);
    shell.deliver(id, 6, 10);
    assert.deepEqual(control.progressed, [[3, 10]]);
    assert.equal(shell.listeners.size, 0);
});

test("a failed upload stops listening to the host", async () => {
    const shell = fakeHost();
    const log = {};
    const sending = sendTracked("/api/x", { size: 10 }, controlLog(), { win: { starcoreHost: shell }, Request: fakeRequestClass(log) });
    log.request.onerror();
    await assert.rejects(sending, /failed/);
    assert.equal(shell.listeners.size, 0);
});

test("in a browser sendTracked sends no header of the host's and keeps its own progress", async () => {
    const log = {};
    const control = controlLog();
    const sending = sendTracked("/api/x", { size: 10 }, control, { win: {}, Request: fakeRequestClass(log) });
    assert.equal(log.request.headers["X-StarCore-Body-Length"], undefined);
    assert.equal(log.request.headers["X-StarCore-Transfer"], undefined);
    log.request.upload.onprogress({ loaded: 5, total: 10, lengthComputable: true });
    log.request.answer(201, { id: 1 });
    assert.deepEqual(await sending, { status: 201, payload: { id: 1 } });
    assert.deepEqual(control.progressed, [[5, 10]]);
});
