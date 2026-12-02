import assert from "node:assert/strict";
import { test } from "node:test";

import { LoadSource } from "../src/core/load-source.js";

test("a load takes the server when it answers, the shipped copy when it does not", async () => {
    assert.equal(await new LoadSource({ probe: async () => true }).begin(), "server");
    assert.equal(await new LoadSource({ probe: async () => false }).begin(), "shipped");
    assert.equal(await new LoadSource({ probe: async () => { throw new Error("down"); } }).begin(), "shipped");
    assert.equal(await new LoadSource({ probe: () => { throw new Error("down at once"); } }).begin(), "shipped");
    assert.equal(await new LoadSource({ probe: async () => "yes" }).begin(), "shipped");
});

test("a server that does not answer in time counts as away", async () => {
    const slow = new LoadSource({ probe: () => new Promise((resolve) => setTimeout(() => resolve(true), 200)), timeoutMs: 20 });
    assert.equal(await slow.begin(), "shipped");
    assert.equal(slow.mode, "shipped");
});

test("the mode holds until the next load begins", async () => {
    let up = true;
    const source = new LoadSource({ probe: async () => up });
    await source.begin();
    up = false;
    assert.equal(source.mode, "server");
    assert.equal(await source.begin(), "shipped");
    assert.equal(source.mode, "shipped");
});

test("before any load, files come from the shipped copy", () => {
    assert.equal(new LoadSource({ probe: async () => true }).mode, "shipped");
});

test("when two loads begin at once, the later one decides", async () => {
    const answers = [];
    const source = new LoadSource({ probe: () => new Promise((resolve) => answers.push(resolve)) });
    const first = source.begin();
    const second = source.begin();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(answers.length, 2);
    answers[1](false);
    assert.equal(await second, "shipped");
    answers[0](true);
    await first;
    assert.equal(source.mode, "shipped");
});
