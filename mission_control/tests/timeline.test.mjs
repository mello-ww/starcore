// A media-grid's timeline bar (change 20), Mission Control's side: where a stop's first item
// is in the loaded run, and the bar as a slider, driven through a small stand-in for the DOM.
// Its look and the grid's scrolling are checked in the browser.
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { seekTarget, thumbItem } from "../ui/gallery.js";
import { createTimelineBar } from "../ui/timeline.js";

const stops = [
    { label: "A", cursor: null, mark: "2020" },
    { label: "B", cursor: "c1", mark: "2020" },
    { label: "C", cursor: "c2", mark: "2019" },
    { label: "D", cursor: "c3", mark: "2019" },
    { label: "E", cursor: "c4", mark: "2018" },
];

test("a stop's first item is found when the run began at the start", () => {
    assert.equal(seekTarget(["A", "A", "B"], stops, 0, null), 0);
    assert.equal(seekTarget(["A", "A", "B"], stops, 1, null), 2);
    assert.equal(seekTarget(["A", "A", "B"], stops, 2, null), -1);
});

test("a stop's first item is found when the run began at a stop's cursor", () => {
    assert.equal(seekTarget(["B", "B", "C"], stops, 1, "c1"), 0);
    assert.equal(seekTarget(["B", "B", "C"], stops, 2, "c1"), 2);
    assert.equal(seekTarget(["B", "B", "C"], stops, 0, "c1"), -1);
});

test("when the run's start is unknown only a stop that follows another is found", () => {
    assert.equal(seekTarget(["B", "B", "C"], stops, 1, undefined), -1);
    assert.equal(seekTarget(["B", "B", "C"], stops, 2, undefined), 2);
    assert.equal(seekTarget(["B"], stops, 9, null), -1);
});

test("the thumb follows the item at the top, and the last item once the run is scrolled to its end", () => {
    assert.equal(thumbItem(3, 10, false), 3);
    assert.equal(thumbItem(3, 10, true), 9, "the last month can be too short to reach the top");
    assert.equal(thumbItem(-1, 10, false), -1);
    assert.equal(thumbItem(-1, 0, true), -1);
});

// ---------- the bar, on a stand-in DOM ----------

function fakeNode(tag) {
    const listeners = new Map();
    const classes = new Set();
    const node = {
        tagName: tag.toUpperCase(),
        children: [],
        parentNode: null,
        attributes: new Map(),
        style: {},
        textContent: "",
        hidden: false,
        get className() { return [...classes].join(" "); },
        set className(value) { classes.clear(); String(value).split(/\s+/).filter(Boolean).forEach((name) => classes.add(name)); },
        classList: {
            add: (...names) => names.forEach((name) => classes.add(name)),
            remove: (...names) => names.forEach((name) => classes.delete(name)),
            toggle: (name, on) => ((on === undefined ? !classes.has(name) : on) ? classes.add(name) : classes.delete(name), classes.has(name)),
            contains: (name) => classes.has(name),
        },
        setAttribute(name, value) { this.attributes.set(name, String(value)); },
        getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; },
        removeAttribute(name) { this.attributes.delete(name); },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        append(...nodes) { nodes.forEach((child) => this.appendChild(child)); },
        replaceChildren(...nodes) { this.children = []; nodes.forEach((child) => this.appendChild(child)); },
        remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((child) => child !== this); this.parentNode = null; },
        addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(listener); },
        removeEventListener(type, listener) { listeners.set(type, (listeners.get(type) || []).filter((entry) => entry !== listener)); },
        dispatch(type, event = {}) {
            const full = { type, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...event };
            for (const listener of listeners.get(type) || []) listener(full);
            return full;
        },
        getBoundingClientRect() { const height = parseFloat(this.style.height) || 0; return { top: 0, bottom: height, height, left: 0, right: 32, width: 32 }; },
        setPointerCapture() {},
        releasePointerCapture() {},
        hasPointerCapture() { return true; },
        focus() {},
    };
    return node;
}

const fakeDocument = { createElement: (tag) => fakeNode(tag) };

function find(node, test) {
    if (test(node)) return node;
    for (const child of node.children) {
        const found = find(child, test);
        if (found) return found;
    }
    return null;
}

function bar(extra = {}) {
    const seeks = [];
    const made = createTimelineBar({ stops, onSeek: (index, final) => seeks.push([index, final]), reducedMotion: false, document: fakeDocument, ...extra });
    made.setHeight(100);
    const slider = find(made.element, (node) => node.getAttribute("role") === "slider");
    return { made, seeks, slider };
}

test("the bar is a slider over the stops, its value text the label shown", () => {
    const { made, slider } = bar();
    assert.ok(slider, "a slider");
    assert.equal(slider.getAttribute("aria-valuemin"), "0");
    assert.equal(slider.getAttribute("aria-valuemax"), "4");
    assert.equal(slider.getAttribute("tabindex"), "0");
    made.show(2);
    assert.equal(slider.getAttribute("aria-valuenow"), "2");
    assert.equal(slider.getAttribute("aria-valuetext"), "C");
    made.show(-1);
    assert.equal(slider.getAttribute("aria-valuetext"), "C", "-1 leaves the thumb where it is");
});

test("a quiet show places the thumb without bringing the bar into view", () => {
    // after a refresh the grid puts the thumb back on the item at the top, with no scroll
    const { made, slider } = bar();
    made.show(3, { quiet: true });
    assert.equal(slider.getAttribute("aria-valuetext"), "D");
    assert.equal(made.element.classList.contains("is-shown"), false);
    made.show(2);
    assert.equal(made.element.classList.contains("is-shown"), true);
});

test("keys move a stop, a mark, or to either end, each as a final seek", () => {
    const { made, seeks, slider } = bar();
    made.show(1);
    const press = (key) => slider.dispatch("keydown", { key });
    assert.ok(press("ArrowDown").defaultPrevented);
    press("ArrowUp");
    press("PageDown");
    press("PageUp");
    press("End");
    press("Home");
    press("ArrowUp");
    assert.deepEqual(seeks, [[2, true], [1, true], [2, true], [0, true], [4, true], [0, true], [0, true]]);
    assert.equal(slider.getAttribute("aria-valuetext"), "A");
    assert.equal(press("a").defaultPrevented, undefined, "other keys are left alone");
});

test("a drag seeks as it goes and settles on release", () => {
    const { seeks, slider } = bar();
    slider.dispatch("pointerdown", { clientY: 10, pointerId: 1, button: 0 });
    slider.dispatch("pointermove", { clientY: 12, pointerId: 1 });
    slider.dispatch("pointermove", { clientY: 55, pointerId: 1 });
    slider.dispatch("pointerup", { clientY: 55, pointerId: 1 });
    assert.deepEqual(seeks, [[0, false], [2, false], [2, true]]);
    assert.equal(slider.getAttribute("aria-valuetext"), "C");
});

test("a press settles at once, and holding still settles once", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
        const { made, seeks, slider } = bar();
        slider.dispatch("pointerdown", { clientY: 95, pointerId: 1, button: 0 });
        slider.dispatch("pointerup", { clientY: 95, pointerId: 1 });
        assert.deepEqual(seeks, [[4, false], [4, true]]);
        seeks.length = 0;
        slider.dispatch("pointerdown", { clientY: 30, pointerId: 2, button: 0 });
        mock.timers.tick(249);
        assert.deepEqual(seeks, [[1, false]]);
        mock.timers.tick(1);
        assert.deepEqual(seeks, [[1, false], [1, true]]);
        made.show(3);
        assert.equal(slider.getAttribute("aria-valuetext"), "B", "the grid's scroll leaves a held thumb alone");
        slider.dispatch("pointerup", { clientY: 30, pointerId: 2 });
        assert.deepEqual(seeks, [[1, false], [1, true]], "no second settle for the same stop");
        made.destroy();
    } finally {
        mock.timers.reset();
    }
});
