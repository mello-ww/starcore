import assert from "node:assert/strict";
import { test } from "node:test";

import { progressGate } from "../src/core/progress.js";

test("progress passes at most every interval, and always at the end", () => {
    let now = 0;
    const gate = progressGate(100, () => now);
    assert.equal(gate(1, 10), true);
    now = 50; assert.equal(gate(2, 10), false);
    now = 60; assert.equal(gate(10, 10), true);
    now = 70; assert.equal(gate(10, 10), false);
});

test("after a quiet interval the next piece passes", () => {
    let now = 0;
    const gate = progressGate(100, () => now);
    gate(1, 1000);
    now = 99; assert.equal(gate(2, 1000), false);
    now = 100; assert.equal(gate(3, 1000), true);
    now = 150; assert.equal(gate(4, 1000), false);
    now = 210; assert.equal(gate(5, 1000), true);
});

test("an empty body has its end, once", () => {
    const gate = progressGate(100, () => 0);
    assert.equal(gate(0, 0), true);
    assert.equal(gate(0, 0), false);
});
