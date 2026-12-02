import assert from "node:assert/strict";
import { test } from "node:test";

import { createStore } from "../src/core/store.js";

function memory(files = new Map()) {
    return {
        files,
        read: (name) => files.get(name) ?? null,
        write: (name, text) => files.set(name, text),
        encrypt: (text) => Buffer.from("enc:" + text),
        decrypt: (bytes) => {
            const text = bytes.toString();
            if (!text.startsWith("enc:")) throw new Error("not ours");
            return text.slice(4);
        },
        canEncrypt: () => true,
    };
}

test("tokens are written encrypted and read back", () => {
    const files = new Map();
    const store = createStore({ read: (n) => files.get(n) ?? null, write: (n, t) => files.set(n, t),
        encrypt: (t) => Buffer.from("enc:" + t), decrypt: (b) => b.toString().slice(4), canEncrypt: () => true });
    store.setToken("a", "secret-token");
    assert.equal(files.get("tokens.json").includes("secret-token"), false);
    assert.equal(store.token("a"), "secret-token");
    store.clearToken("a");
    assert.equal(store.token("a"), null);
});

test("a token written by one run is read by the next", () => {
    const disk = memory();
    createStore(disk).setToken("a", "secret-token");
    const next = createStore(memory(disk.files));
    assert.equal(next.token("a"), "secret-token");
    next.clearToken("a");
    assert.equal(createStore(memory(disk.files)).token("a"), null);
});

test("one server's token is never another's", () => {
    const store = createStore(memory());
    store.setToken("a", "token-a");
    store.setToken("b", "token-b");
    assert.equal(store.token("a"), "token-a");
    assert.equal(store.token("b"), "token-b");
    store.clearToken("a");
    assert.equal(store.token("a"), null);
    assert.equal(store.token("b"), "token-b");
    for (const odd of ["__proto__", "constructor", "toString", "", undefined]) {
        assert.equal(store.token(odd), null, String(odd));
    }
});

test("without encryption a token lives in memory only", () => {
    const files = new Map();
    const store = createStore({ read: () => null, write: (n, t) => files.set(n, t), encrypt: null, decrypt: null, canEncrypt: () => false });
    store.setToken("a", "secret-token");
    assert.equal(store.token("a"), "secret-token");
    assert.equal(files.has("tokens.json"), false);
});

test("a token that cannot be read back is absent", () => {
    const disk = memory();
    disk.files.set("tokens.json", JSON.stringify({ a: Buffer.from("garbage").toString("base64"), b: 7 }));
    const store = createStore(disk);
    assert.equal(store.token("a"), null);
    assert.equal(store.token("b"), null);
    disk.files.set("tokens.json", "{not json");
    assert.equal(createStore(disk).token("a"), null);
    const locked = createStore({ ...memory(disk.files), canEncrypt: () => false });
    assert.equal(locked.token("a"), null);
});

test("a damaged file is an empty list, not a crash", () => {
    const store = createStore({ read: () => "{not json", write: () => {}, encrypt: null, decrypt: null, canEncrypt: () => false });
    assert.deepEqual(store.state(), { servers: [], active: null });
    for (const odd of ["null", "[]", "7", "{\"servers\":7}", "{\"servers\":[null,7,{}]}"]) {
        const other = createStore({ read: () => odd, write: () => {}, encrypt: null, decrypt: null, canEncrypt: () => false });
        assert.deepEqual(other.state(), { servers: [], active: null }, odd);
    }
});

test("the list of servers is saved and read back", () => {
    const disk = memory();
    const state = { servers: [{ id: "a", name: "Home", origin: "http://server.test:8090" }, { id: "b", name: "Other", origin: "https://other.test" }], active: "b" };
    createStore(disk).save(state);
    assert.deepEqual(createStore(memory(disk.files)).state(), state);
});

test("what was edited by hand into the list is checked again", () => {
    const disk = memory();
    disk.files.set("servers.json", JSON.stringify({
        servers: [
            { id: "a", name: "Home", origin: "http://server.test:8090" },
            { id: "b", name: "Path", origin: "http://server.test:8090/app" },
            { id: "c", name: "File", origin: "file:///C:/x" },
            { id: "a", name: "Twice", origin: "https://other.test" },
            { id: "../d", name: "Odd id", origin: "https://other.test" },
            { id: "e", name: "x".repeat(200), origin: "HTTPS://Other.Test/" },
            { id: "f", name: 7, origin: "https://third.test" },
        ],
        active: "c",
    }));
    assert.deepEqual(createStore(disk).state(), {
        servers: [
            { id: "a", name: "Home", origin: "http://server.test:8090" },
            { id: "e", name: "x".repeat(60), origin: "https://other.test" },
            { id: "f", name: "third.test", origin: "https://third.test" },
        ],
        active: "a",
    });
});
