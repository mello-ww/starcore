import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assess, releaseLinks } from "../updates.js";

const { cases } = JSON.parse(readFileSync(new URL("../../contracts/updates/cases.json", import.meta.url), "utf8"));

for (const item of cases) {
    test(`updates: ${item.name}`, () => {
        const result = assess({ app: item.app, engine: item.engine, latest: item.latest });
        assert.deepEqual(result.behind.map((entry) => entry.id), item.behind);
        assert.equal(result.ahead.length, item.ahead);
        assert.equal(result.signature === "", item.behind.length === 0);
    });
}

test("updates: the signature changes when something else falls behind", () => {
    const first = assess({ engine: { version: "0.1.0", build: 1 }, latest: { version: "0.2.0" } });
    const second = assess({ engine: { version: "0.1.0", build: 1 }, latest: { version: "0.3.0" } });
    assert.notEqual(first.signature, second.signature);
});

test("updates: only https links are offered", () => {
    assert.deepEqual(releaseLinks({ url: "https://example.test/r", apk_url: "javascript:alert(1)" }), { page: "https://example.test/r", apk: null });
    assert.deepEqual(releaseLinks(null), { page: null, apk: null });
});
