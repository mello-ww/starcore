import assert from "node:assert/strict";
import { test } from "node:test";

import { COMMANDS, cleanPlayback, trustedSender } from "../src/core/bridge-rules.js";

test("only the app page's main frame is heard", () => {
    assert.equal(trustedSender({ url: "starcore://app/#/x", isMainFrame: true }), true);
    assert.equal(trustedSender({ url: "starcore://app/", isMainFrame: true }), true);
    for (const no of [{ url: "starcore://app/", isMainFrame: false }, { url: "starcore://app/api/doc.html", isMainFrame: true },
        { url: "starcore://shell/servers.html", isMainFrame: true }, { url: "https://elsewhere.test/", isMainFrame: true },
        { url: "starcore://app/?x=1", isMainFrame: true }, { url: "", isMainFrame: true }, { url: undefined, isMainFrame: true }, {}]) {
        assert.equal(trustedSender(no), false, String(no.url));
    }
    assert.equal(trustedSender(undefined), false);
});

test("a playback report is cleaned or dropped", () => {
    assert.deepEqual(cleanPlayback({ state: "playing", title: "A\nB\u0007 & C", artist: "x".repeat(5000), extra: 1 }),
        { state: "playing", title: "A B & C", artist: "x".repeat(200) });
    assert.deepEqual(cleanPlayback({ state: "none" }), { state: "none", title: "", artist: "" });
    assert.deepEqual(cleanPlayback({ state: "paused", title: "  ‮evil line\u0085 ", artist: "\t" }),
        { state: "paused", title: "evil line", artist: "" });
    for (const bad of [null, undefined, "playing", [], { state: "exploding" }, { state: "playing", title: 7 },
        { state: "playing", artist: {} }, { state: "toString" }]) {
        assert.equal(cleanPlayback(bad), null, JSON.stringify(bad));
    }
});

test("a cut never splits a character in two", () => {
    const report = cleanPlayback({ state: "playing", title: "\u{1F3B5}".repeat(300), artist: "" });
    assert.equal(Array.from(report.title).length, 200);
    assert.equal(report.title, "\u{1F3B5}".repeat(200));
});

test("the commands the shell may send to the page", () => {
    assert.deepEqual(COMMANDS, ["toggle", "next", "previous"]);
    assert.ok(Object.isFrozen(COMMANDS));
});
