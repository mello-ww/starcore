// The media-grid's pure helpers (UI contract 1.2), Mission Control's side: what a tile's kind
// and key resolve to, and a video's duration badge. The grid itself is checked in the browser.
import assert from "node:assert/strict";
import test from "node:test";

import { clock, GRID_PAGE, GRID_SIZES, GRID_TARGETS, gridSize, gridSizeKey, itemKey, keptRows, mediaKind, quickAction, rowTarget, runAnchor, swipeStep, tileAction, tileIcon } from "../ui/gallery.js";
import { justifyAround, justifyRows } from "../ui/justified.js";
import { isMetered, VERSION_CHOICE_KEY, versionEntries } from "../ui/versions.js";

test("a tile is a video only when its kind says so", () => {
    assert.equal(mediaKind("video"), "video");
    assert.equal(mediaKind("image"), "image");
    assert.equal(mediaKind("audio"), "image");
    assert.equal(mediaKind(null), "image");
});

test("an item's key is its key binding, else its position", () => {
    const block = { item: { key: "$.id" } };
    assert.equal(itemKey(block, { id: 7 }, 0, {}), "7");
    assert.equal(itemKey(block, { id: null }, 3, {}), "#3");
    assert.equal(itemKey({ item: {} }, { id: 7 }, 2, {}), "#2");
});

test("a video's badge reads like a player's clock", () => {
    assert.equal(clock(5), "0:05");
    assert.equal(clock(65), "1:05");
    assert.equal(clock(3725), "1:02:05");
    assert.equal(clock(null), "0:00");
});

test("a page of tiles matches the app's", () => {
    assert.equal(GRID_PAGE, 60);
});

test("a person's choice of thumbnail size wins over the document's, when it is one of the sizes", () => {
    assert.deepEqual(GRID_SIZES, ["small", "medium", "large"]);
    assert.equal(gridSize({ size: "large" }, "small"), "small");
    assert.equal(gridSize({ size: "large" }, null), "large");
    assert.equal(gridSize({}, null), "medium");
    assert.equal(gridSize({ size: "small" }, "huge"), "small");  // a stored value from elsewhere
});

test("each grid remembers its own size", () => {
    assert.equal(gridSizeKey({ id: "library" }), "media-grid:library:size");
    assert.equal(gridSizeKey({}), "media-grid:grid:size");
    assert.notEqual(gridSizeKey({ id: "library" }), gridSizeKey({ id: "trash" }));
});

test("a tile runs the grid's action, or the first open entry that is visible and can run here", () => {
    const all = () => true;
    const noOwn = (action) => action.own === undefined;
    const navigate = { navigate: "album", params: { id: "$.id" } };
    const own = { own: "locked" };
    assert.equal(tileAction({ action: navigate }, { data: {} }, all), navigate);
    const block = { open: [{ visible: "$.locked", action: own }, { action: navigate }] };
    assert.equal(tileAction(block, { data: { locked: true } }, all), own);
    assert.equal(tileAction(block, { data: { locked: false } }, all), navigate);
    // without an own interface the entry is skipped, so the tile opens what follows - or nothing
    assert.equal(tileAction(block, { data: { locked: true } }, noOwn), navigate);
    assert.equal(tileAction({ open: [{ visible: "$.locked", action: own }] }, { data: { locked: true } }, noOwn), null);
    assert.equal(tileAction({ viewer: {} }, { data: {} }, all), null);
});

test("an item's icon is a shared icon, or none", () => {
    assert.equal(tileIcon({ item: { icon: "$.icon" } }, { data: { icon: "lock" } }), "lock");
    assert.equal(tileIcon({ item: { icon: "folder" } }, { data: {} }), "folder");
    assert.equal(tileIcon({ item: { icon: "$.icon" } }, { data: { icon: "<svg>" } }), null);
    assert.equal(tileIcon({ item: {} }, { data: {} }), null);
    // one of the document's own icons (UI contract 1.2), only when the document has it
    const own = { albums: { fallback: "folder", stroke: 1.6, paths: ["M1 1L2 2"] } };
    assert.equal(tileIcon({ item: { icon: "$.icon" } }, { data: { icon: "albums" } }, own), "albums");
    assert.equal(tileIcon({ item: { icon: "$.icon" } }, { data: { icon: "albums" } }), null);
    assert.equal(tileIcon({ item: { icon: "$.icon" } }, { data: { icon: "toString" } }, own), null);
});

test("a tile's quick action is the first visible entry that can run here", () => {
    const add = { label: "Favorite", icon: "heart", visible: "$.can_favorite", action: { route: "fav" } };
    const remove = { label: "Unfavorite", icon: "heart", style: "primary", visible: "$.favorite", action: { route: "unfav" } };
    const block = { quick: [add, remove] };
    assert.equal(quickAction(block, { data: { can_favorite: true } }, () => true), add);
    assert.equal(quickAction(block, { data: { favorite: true } }, () => true), remove);
    assert.equal(quickAction(block, { data: {} }, () => true), null);
    assert.equal(quickAction(block, { data: { favorite: true } }, () => false), null);
    assert.equal(quickAction({}, { data: {} }, () => true), null);
});

test("a deliberate sideways swipe moves the viewer, as Photo's own page did", () => {
    assert.equal(swipeStep(-120, 10), 1);   // to the left: the next item
    assert.equal(swipeStep(90, -20), -1);   // to the right: the previous one
    assert.equal(swipeStep(30, 0), 0);      // too short: a tap
    assert.equal(swipeStep(-80, 70), 0);    // too steep: a scroll
    assert.equal(swipeStep(0, 0), 0);
});

test("a natural grid aims its rows at the height its size gives", () => {
    assert.deepEqual(GRID_TARGETS, { small: 96, medium: 132, large: 200 });
    assert.equal(rowTarget("medium", 900), 132);
    assert.equal(rowTarget("full", 900), 900);
    assert.equal(rowTarget("huge", 900), 132);
});

test("a group's anchor is where the run began within it: all of a group above it, none of one after", () => {
    assert.equal(runAnchor(0, 10, 0), 0);  // nothing put above
    assert.equal(runAnchor(0, 10, 4), 4);  // the run began at the group's fifth tile
    assert.equal(runAnchor(0, 10, 25), 10);  // the whole group was put above
    assert.equal(runAnchor(30, 10, 25), 0);  // a group after the run's start
});

test("tiles added after a group's rows change only its short last row, so the others stay drawn", () => {
    const ratios = [1.33, 0.75, 1.78, 0.56, 1.5, 1, 0.67, 2, 1.33, 0.75, 1.2, 0.8, 1.6, 1.1, 0.9, 1.4];
    for (const anchor of [0, 3, 7]) {
        for (let length = anchor; length < ratios.length; length += 1) {
            const rows = justifyAround(ratios.slice(0, length), anchor, 360, 3, 118);
            let back = 0;
            for (let sum = 0; sum < anchor; back += 1) {
                sum += rows[back].count;  // the rows laid upward hold the tiles before the anchor
            }
            const keep = keptRows(rows, back);
            const at = rows.slice(0, keep).reduce((sum, row) => sum + row.count, 0);
            const whole = justifyAround(ratios, anchor, 360, 3, 118);
            // the rows kept, then the rest laid from where they end, are the whole group's rows
            assert.deepEqual(rows.slice(0, keep).concat(justifyRows(ratios.slice(at), 360, 3, 118)), whole, `${anchor} ${length}`);
        }
    }
});

test("a metered connection is cellular or one asking to save data", () => {
    assert.equal(isMetered({ type: "cellular" }), true);
    assert.equal(isMetered({ type: "wifi", saveData: true }), true);
    assert.equal(isMetered({ type: "wifi", saveData: false }), false);
    assert.equal(isMetered({}), false);
    assert.equal(isMetered(undefined), null);
    assert.equal(isMetered(null), null);
});

test("the versions menu offers Auto, Original and each version, a version being prepared disabled", () => {
    const versions = [{ name: "720p", label: "720p", short: 720, ready: false }, { name: "480p", label: "480p", short: 480, ready: true }];
    const entries = versionEntries("480p", versions);
    assert.deepEqual(entries.map((entry) => entry.value), ["auto", "original", "720p", "480p"]);
    assert.deepEqual(entries[0], { value: "auto", label: "Auto", note: null, disabled: false, selected: false });
    assert.deepEqual(entries[1], { value: "original", label: "Original", note: null, disabled: false, selected: false });
    assert.deepEqual(entries[2], { value: "720p", label: "720p", note: "preparing", disabled: true, selected: false });
    assert.deepEqual(entries[3], { value: "480p", label: "480p", note: null, disabled: false, selected: true });
    // nothing stored, or a choice that is no entry: Auto is the one selected
    assert.equal(versionEntries(null, versions)[0].selected, true);
    assert.equal(versionEntries("1080p", versions)[0].selected, true);
    assert.equal(versionEntries("original", versions)[1].selected, true);
    assert.deepEqual(versionEntries("auto", null).map((entry) => entry.value), ["auto", "original"]);
    assert.equal(VERSION_CHOICE_KEY, "video-version");
});
