// The shared renderer's own helpers: a page drawn again keeps its scroll position only while it
// shows the same data.
import assert from "node:assert/strict";
import test from "node:test";

import { drawnPage } from "../ui/renderer.js";

test("a page drawn again keeps its scroll only when it shows the same data", () => {
    const page = { source: { route: "gallery?limit=120&group={$state.group}" }, blocks: [] };
    const month = drawnPage("library", {}, page, { group: "month" });
    // a refresh, or a change of state its data does not read: the same drawing
    assert.equal(drawnPage("library", {}, page, { group: "month" }), month);
    assert.equal(drawnPage("library", {}, page, { group: "month", open: true }), month);
    // another grouping is another collection: shown from its start
    assert.notEqual(drawnPage("library", {}, page, { group: "camera" }), month);
    assert.notEqual(drawnPage("library", { album: "1" }, page, { group: "month" }), month);
    assert.notEqual(drawnPage("albums", {}, page, { group: "month" }), month);
    // a page without data of its own: its name and parameters
    assert.equal(drawnPage("about", {}, { blocks: [] }, { tab: "a" }), drawnPage("about", {}, { blocks: [] }, { tab: "b" }));
});
