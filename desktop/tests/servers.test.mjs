import assert from "node:assert/strict";
import { test } from "node:test";

import {
    activeServer,
    addServer,
    emptyState,
    normalizeOrigin,
    partitionFor,
    removeServer,
    setActive,
} from "../src/core/servers.js";

test("an address becomes an origin", () => {
    assert.deepEqual(normalizeOrigin(" http://server.test:8090/ "), { ok: true, origin: "http://server.test:8090" });
    assert.deepEqual(normalizeOrigin("server.test:8090"), { ok: true, origin: "http://server.test:8090" });
    assert.deepEqual(normalizeOrigin("HTTPS://Server.Test"), { ok: true, origin: "https://server.test" });
});

test("anything but an origin is refused", () => {
    for (const bad of ["", "ftp://server.test", "http://user:pw@server.test", "http://server.test/app",
        "http://server.test/?a=1", "http://server.test/#x", "starcore://app", "javascript:alert(1)"]) {
        const result = normalizeOrigin(bad);
        assert.equal(result.ok, false, bad);
        assert.equal(typeof result.error, "string", bad);
        assert.ok(result.error.length > 0, bad);
    }
});

test("something that is not text is refused, not thrown on", () => {
    for (const bad of [undefined, null, 42, {}, "http://", "http://exa mple.test", "a".repeat(3000)]) {
        assert.equal(normalizeOrigin(bad).ok, false, String(bad).slice(0, 20));
    }
});

test("the first server added is active, and removing the active one moves on", () => {
    let state = addServer(emptyState(), { name: "Home", origin: "http://server.test:8090" }, () => "a");
    state = addServer(state, { name: "Other", origin: "https://other.test" }, () => "b");
    assert.equal(state.active, "b");
    state = removeServer(state, "b");
    assert.equal(state.active, "a");
    assert.equal(removeServer(state, "a").active, null);
    assert.equal(partitionFor("a"), "persist:server-a");
});

test("a name is trimmed, capped at 60 characters, and defaults to the host", () => {
    const state = addServer(emptyState(), { name: "  ", origin: "http://server.test:8090" }, () => "a");
    assert.equal(state.servers[0].name, "server.test:8090");
    const named = addServer(emptyState(), { name: "  Home  ", origin: "http://server.test:8090" }, () => "a");
    assert.equal(named.servers[0].name, "Home");
    const long = addServer(emptyState(), { name: "x".repeat(200), origin: "http://server.test:8090" }, () => "a");
    assert.equal(long.servers[0].name.length, 60);
});

test("removing a server that is not the active one leaves the active one", () => {
    let state = addServer(emptyState(), { name: "Home", origin: "http://server.test:8090" }, () => "a");
    state = addServer(state, { name: "Other", origin: "https://other.test" }, () => "b");
    state = removeServer(state, "a");
    assert.equal(state.active, "b");
    assert.deepEqual(state.servers.map((server) => server.id), ["b"]);
    assert.deepEqual(removeServer(state, "nobody"), state);
});

test("only a known server becomes active", () => {
    let state = addServer(emptyState(), { name: "Home", origin: "http://server.test:8090" }, () => "a");
    state = addServer(state, { name: "Other", origin: "https://other.test" }, () => "b");
    assert.equal(setActive(state, "a").active, "a");
    assert.equal(setActive(state, "nobody").active, "b");
    assert.deepEqual(activeServer(setActive(state, "a")), { id: "a", name: "Home", origin: "http://server.test:8090" });
    assert.equal(activeServer(emptyState()), null);
});

test("a change returns a new state and leaves the old one as it was", () => {
    const before = emptyState();
    const after = addServer(before, { name: "Home", origin: "http://server.test:8090" }, () => "a");
    assert.notEqual(after, before);
    assert.deepEqual(before, { servers: [], active: null });
});
