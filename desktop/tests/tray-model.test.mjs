import assert from "node:assert/strict";
import { test } from "node:test";

import { closeAction, trayModel } from "../src/core/tray-model.js";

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

test("before any report the icon is idle", () => {
    for (const nothing of [null, undefined]) {
        const model = trayModel(nothing);
        assert.equal(model.tooltip, "StarCore");
        assert.equal(model.items[1].label, "Play");
        assert.equal(model.items[1].enabled, false);
    }
});

test("a track with no title still has a tooltip", () => {
    assert.equal(trayModel({ state: "playing", title: "", artist: "Someone" }).tooltip, "Someone");
    assert.equal(trayModel({ state: "playing", title: "", artist: "" }).tooltip, "StarCore");
});

test("a tooltip fits the system's limit", () => {
    assert.equal(trayModel({ state: "playing", title: "x".repeat(200), artist: "y".repeat(200) }).tooltip.length, 127);
    const wide = trayModel({ state: "playing", title: "\u{1F3B5}".repeat(100), artist: "" }).tooltip;
    assert.ok(wide.length <= 127);
    assert.equal(wide, "\u{1F3B5}".repeat(Math.floor(127 / 2)));
});

test("closing hides the window while audio plays, and quits otherwise", () => {
    assert.equal(closeAction({ state: "playing", title: "", artist: "" }), "hide");
    assert.equal(closeAction({ state: "paused", title: "", artist: "" }), "quit");
    assert.equal(closeAction({ state: "none", title: "", artist: "" }), "quit");
    assert.equal(closeAction(null), "quit");
});
