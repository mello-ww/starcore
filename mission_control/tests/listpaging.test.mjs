// A list that arrives page by page (UI contract 1.2 `more`), Mission Control's side: the rows it
// shows, the pages it loads and the ones it drops. The drawing is checked in the browser.
import assert from "node:assert/strict";
import test from "node:test";

import { createListPaging } from "../ui/listpaging.js";

const block = {
    type: "list", items: "$.files", item: { title: "$.name" },
    more: { route: "view?path={$params.path}&part=files&cursor={$value}", cursor: "$.files_next" },
};

function pages(answers) {
    const asked = [];
    return {
        asked,
        load: (route) => {
            asked.push(route);
            const answer = answers.shift();
            return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
        },
    };
}

const scope = (data, path = "/srv") => ({ data, page: data, params: { path }, state: {} });

test("a list without more shows its page data as it is", () => {
    const paging = createListPaging(pages([]));
    const plain = { type: "list", items: "$.files", item: { title: "$.name" } };
    assert.deepEqual(paging.rows(plain, scope({ files: [{ name: "a" }] })), [{ name: "a" }]);
});

test("each page comes from the cursor the provider gave, until it gives none", async () => {
    const server = pages([
        { files: [{ name: "c" }, { name: "d" }], files_next: "d" },
        { files: [{ name: "e" }], files_next: null },
    ]);
    const paging = createListPaging(server);
    const first = scope({ files: [{ name: "a" }, { name: "b" }], files_next: "b" });
    assert.deepEqual(paging.rows(block, first).map((row) => row.name), ["a", "b"]);
    assert.equal(paging.status(block).more, true);

    assert.deepEqual((await paging.loadMore(block)).map((row) => row.name), ["c", "d"]);
    assert.deepEqual((await paging.loadMore(block)).map((row) => row.name), ["e"]);
    assert.deepEqual(server.asked, ["view?path=%2Fsrv&part=files&cursor=b", "view?path=%2Fsrv&part=files&cursor=d"]);
    assert.equal(paging.status(block).more, false);
    assert.deepEqual(await paging.loadMore(block), []);
    assert.deepEqual(paging.rows(block, first).map((row) => row.name), ["a", "b", "c", "d", "e"]);
});

test("a row is never shown twice, and the same cursor again ends the list", async () => {
    const paging = createListPaging(pages([{ files: [{ name: "b" }, { name: "c" }], files_next: "b" }]));
    paging.rows(block, scope({ files: [{ name: "a" }, { name: "b" }], files_next: "b" }));
    assert.deepEqual((await paging.loadMore(block)).map((row) => row.name), ["c"]);
    assert.equal(paging.status(block).more, false);
});

test("one page at a time", async () => {
    const server = pages([{ files: [{ name: "b" }], files_next: null }]);
    const paging = createListPaging(server);
    paging.rows(block, scope({ files: [{ name: "a" }], files_next: "a" }));
    const first = paging.loadMore(block);
    assert.equal(paging.status(block).loading, true);
    const second = paging.loadMore(block);
    assert.deepEqual((await first).map((row) => row.name), ["b"]);
    assert.deepEqual(await second, []);
    assert.equal(server.asked.length, 1);
});

test("a page that arrives after the list changed is dropped", async () => {
    let release;
    const paging = createListPaging({ load: () => new Promise((resolve) => { release = resolve; }) });
    paging.rows(block, scope({ files: [{ name: "a" }], files_next: "a" }, "/one"));
    const pending = paging.loadMore(block);
    const other = scope({ files: [{ name: "x" }], files_next: null }, "/two");
    paging.rows(block, other);
    release({ files: [{ name: "late" }], files_next: "late" });
    assert.deepEqual(await pending, []);
    assert.deepEqual(paging.rows(block, other).map((row) => row.name), ["x"]);
    assert.equal(paging.status(block).more, false);
});

test("a refresh of the same list loads back as many pages as it had", async () => {
    const paging = createListPaging(pages([
        { files: [{ name: "b" }], files_next: "b" },
        { files: [{ name: "b" }], files_next: "b" },
    ]));
    paging.rows(block, scope({ files: [{ name: "a" }], files_next: "a" }));
    await paging.loadMore(block);
    paging.rows(block, scope({ files: [{ name: "a" }], files_next: "a" }));  // fresh data, same folder
    assert.equal(paging.status(block).restoring, true);
    await paging.loadMore(block);
    assert.equal(paging.status(block).restoring, false);
});

test("a failed page says why, and the next try asks again", async () => {
    const server = pages([new Error("Server unreachable"), { files: [{ name: "b" }], files_next: null }]);
    const paging = createListPaging(server);
    paging.rows(block, scope({ files: [{ name: "a" }], files_next: "a" }));
    assert.deepEqual(await paging.loadMore(block), []);
    assert.equal(paging.status(block).error, "Server unreachable");
    assert.equal(paging.status(block).more, true);
    assert.deepEqual((await paging.loadMore(block)).map((row) => row.name), ["b"]);
    assert.equal(paging.status(block).error, null);
});

test("a page route outside the Satellite is never asked for", async () => {
    const server = pages([]);
    const paging = createListPaging(server);
    const outside = { ...block, more: { route: "../other?cursor={$value}", cursor: "$.next" } };
    paging.rows(outside, scope({ files: [{ name: "a" }], next: "a" }));
    assert.deepEqual(await paging.loadMore(outside), []);
    assert.equal(server.asked.length, 0);
    assert.match(paging.status(outside).error, /outside/);
});

const tracks = {
    type: "media-list", items: "$.tracks", item: { title: "$.title", key: "$.id" },
    more: { route: "library?tab=liked&cursor={$value}", cursor: "$.cursor" },
};

test("a row with a key is the same row however it changed: a page that repeats it adds nothing", async () => {
    const server = pages([{ tracks: [{ id: "t2", title: "Two", liked: true }, { id: "t3", title: "Three" }], cursor: null }]);
    const paging = createListPaging(server);
    const first = scope({ tracks: [{ id: "t1", title: "One" }, { id: "t2", title: "Two", liked: false }], cursor: "2" });
    paging.rows(tracks, first);
    const added = await paging.loadMore(tracks);
    assert.deepEqual(added.map((row) => row.id), ["t3"]);
    assert.deepEqual(paging.rows(tracks, first).map((row) => row.id), ["t1", "t2", "t3"]);
});

test("back to a page: its loaded pages are there at once, and fresh data keeps them", async () => {
    const server = pages([
        { tracks: [{ id: "t3" }, { id: "t4" }], cursor: "4" },
        { tracks: [{ id: "t5" }], cursor: null },
    ]);
    const paging = createListPaging(server);
    const data = { tracks: [{ id: "t1" }, { id: "t2" }], cursor: "2" };
    paging.rows(tracks, scope(data));
    await paging.loadMore(tracks);
    const kept = paging.snapshot();

    paging.reset();  // another page was opened meanwhile
    paging.restore(kept);
    assert.deepEqual(paging.rows(tracks, scope(data)).map((row) => row.id), ["t1", "t2", "t3", "t4"]);
    assert.equal(paging.status(tracks).restoring, false, "nothing to load back");

    // the page data arrives again: its first page is the fresh one (t2 went), the rest stays
    const fresh = { tracks: [{ id: "t1" }, { id: "t3" }], cursor: "2" };
    assert.deepEqual(paging.rows(tracks, scope(fresh)).map((row) => row.id), ["t1", "t3", "t4"]);
    assert.equal(server.asked.length, 1);
    // and the next page follows on from where the person was
    assert.deepEqual((await paging.loadMore(tracks)).map((row) => row.id), ["t5"]);
    assert.equal(server.asked[1], "library?tab=liked&cursor=4");
});

// ---------- the page before, and a jump (change 20) ----------

const photos = {
    type: "media-grid", items: "$.items", item: { key: "$.id" },
    more: { route: "items?cursor={$value}", cursor: "$.next", previous: "$.previous" },
};

/** A provider answering by cursor: each answer a page, an Error, or a list of them in turn;
 * `hold(cursor)` keeps that cursor's next answer until `release(cursor)`. */
function byCursor(answers) {
    const asked = [];
    const held = new Map();
    const waiting = new Set();
    return {
        asked,
        hold: (cursor) => waiting.add(cursor),
        release: (cursor) => held.get(cursor)(),
        load: (route) => {
            const cursor = decodeURIComponent(route.split("cursor=")[1]);
            asked.push(cursor);
            const entry = answers[cursor];
            const answer = Array.isArray(entry) ? entry.shift() : entry;
            const settle = () => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer));
            if (waiting.has(cursor)) {
                waiting.delete(cursor);
                return new Promise((resolve) => held.set(cursor, () => resolve(settle())));
            }
            return settle();
        },
    };
}

const ids = (rows) => rows.map((row) => row.id);
const items = (...names) => names.map((id) => ({ id }));

test("the page before the run comes from the cursor the provider gave, and is put before it", async () => {
    const server = byCursor({ b: { items: items("a", "b"), next: "c", previous: null } });
    const paging = createListPaging(server);
    const first = scope({ items: items("c", "d"), next: null, previous: "b" });
    assert.deepEqual(ids(paging.rows(photos, first)), ["c", "d"]);
    assert.equal(paging.status(photos).previous, true);
    assert.equal(paging.origin(photos), null);
    assert.deepEqual(ids(await paging.loadPrevious(photos)), ["a", "b"]);
    assert.deepEqual(ids(paging.rows(photos, first)), ["a", "b", "c", "d"]);
    assert.deepEqual(server.asked, ["b"]);
    assert.equal(paging.status(photos).previous, false);
    assert.equal(paging.origin(photos), null, "the run now begins at the collection's start");
});

test("one page before at a time, and a row is never shown twice", async () => {
    const server = byCursor({ b: { items: items("b", "c"), next: "c", previous: "a" } });
    server.hold("b");
    const paging = createListPaging(server);
    paging.rows(photos, scope({ items: items("c", "d"), next: null, previous: "b" }));
    const first = paging.loadPrevious(photos);
    assert.equal(paging.status(photos).loadingPrevious, true);
    const second = paging.loadPrevious(photos);
    server.release("b");
    assert.deepEqual(ids(await first), ["b"]);
    assert.deepEqual(await second, []);
    assert.equal(server.asked.length, 1);
    assert.equal(paging.status(photos).loadingPrevious, false);
    assert.equal(paging.status(photos).previous, true);
    assert.equal(paging.origin(photos), undefined, "a page was put before the run");
});

test("a page before that brings nothing new ends the loading before", async () => {
    const server = byCursor({ x: { items: items("c"), next: "c", previous: "x" } });
    const paging = createListPaging(server);
    paging.rows(photos, scope({ items: items("c", "d"), next: null, previous: "x" }));
    assert.deepEqual(await paging.loadPrevious(photos), []);
    assert.equal(paging.status(photos).previous, false);
    assert.deepEqual(await paging.loadPrevious(photos), []);
    assert.equal(server.asked.length, 1);
});

test("a failed page before says why, and the next try asks again", async () => {
    const server = byCursor({ b: [new Error("Server unreachable"), { items: items("b"), next: "c", previous: null }] });
    const paging = createListPaging(server);
    paging.rows(photos, scope({ items: items("c"), next: null, previous: "b" }));
    assert.deepEqual(await paging.loadPrevious(photos), []);
    assert.equal(paging.status(photos).errorPrevious, "Server unreachable");
    assert.equal(paging.status(photos).previous, true);
    assert.equal(paging.status(photos).error, null, "the next page's error is its own");
    assert.deepEqual(ids(await paging.loadPrevious(photos)), ["b"]);
    assert.equal(paging.status(photos).errorPrevious, null);
});

test("a jump replaces the run with the page at a cursor", async () => {
    const server = byCursor({ m: { items: items("m1", "m2"), next: "m2", previous: "<m" } });
    const paging = createListPaging(server);
    const first = scope({ items: items("a", "b"), next: "b", previous: null });
    paging.rows(photos, first);
    assert.deepEqual(ids(await paging.jump(photos, "m")), ["m1", "m2"]);
    assert.deepEqual(ids(paging.rows(photos, first)), ["m1", "m2"]);
    const status = paging.status(photos);
    assert.equal(status.more, true);
    assert.equal(status.previous, true);
    assert.equal(paging.origin(photos), "m");
    await paging.loadMore(photos);
    assert.deepEqual(server.asked, ["m", "m2"]);
});

test("a jump to the start is the page data again", async () => {
    const server = byCursor({ m: { items: items("m1"), next: "m1", previous: "<m" } });
    const paging = createListPaging(server);
    const first = scope({ items: items("a", "b"), next: "b", previous: null });
    paging.rows(photos, first);
    await paging.jump(photos, "m");
    assert.deepEqual(ids(await paging.jump(photos, null)), ["a", "b"]);
    assert.deepEqual(ids(paging.rows(photos, first)), ["a", "b"]);
    assert.deepEqual(server.asked, ["m"]);
    assert.equal(paging.origin(photos), null);
    assert.equal(paging.status(photos).previous, false);
    assert.equal(paging.status(photos).more, true);
});

test("the rows put above the page the run began at are counted, and a jump starts again", async () => {
    const server = byCursor({
        m: { items: items("m1", "m2"), next: null, previous: "<m" },
        "<m": { items: items("k1", "k2", "m1"), next: "m", previous: "<k" },
        "<k": { items: items("j1"), next: "k", previous: null },
    });
    const paging = createListPaging(server);
    paging.rows(photos, scope({ items: items("a"), next: "a", previous: null }));
    assert.equal(paging.status(photos).above, 0);
    await paging.jump(photos, "m");
    assert.equal(paging.status(photos).above, 0);
    await paging.loadPrevious(photos);
    assert.equal(paging.status(photos).above, 2);
    await paging.loadPrevious(photos);
    assert.equal(paging.status(photos).above, 3);
    await paging.jump(photos, null);
    assert.equal(paging.status(photos).above, 0);
});

test("of two jumps, only the last one's page is kept", async () => {
    const server = byCursor({ m: { items: items("m1"), next: null, previous: "<m" }, n: { items: items("n1"), next: null, previous: "<n" } });
    server.hold("m");
    const paging = createListPaging(server);
    const first = scope({ items: items("a"), next: "a", previous: null });
    paging.rows(photos, first);
    const early = paging.jump(photos, "m");
    assert.equal(paging.status(photos).jumping, true);
    assert.deepEqual(ids(await paging.jump(photos, "n")), ["n1"]);
    server.release("m");
    // the jump a later one took over has nothing to draw: null, not an empty page
    assert.equal(await early, null);
    assert.deepEqual(ids(paging.rows(photos, first)), ["n1"]);
    assert.equal(paging.origin(photos), "n");
    assert.equal(paging.status(photos).jumping, false);
});

test("a page on its way when a jump starts is dropped", async () => {
    const server = byCursor({ a: { items: items("late"), next: null, previous: "a" }, m: { items: items("m1"), next: null, previous: "<m" } });
    server.hold("a");
    const paging = createListPaging(server);
    const first = scope({ items: items("a"), next: "a", previous: null });
    paging.rows(photos, first);
    const pending = paging.loadMore(photos);
    await paging.jump(photos, "m");
    server.release("a");
    assert.deepEqual(await pending, []);
    assert.deepEqual(ids(paging.rows(photos, first)), ["m1"]);
    assert.equal(paging.status(photos).more, false);
});

test("a refresh of the same collection loads the page that held the marked row, then as many after it", async () => {
    const server = byCursor({
        m: { items: items("m1"), next: "m1", previous: "<m" },
        m1: [{ items: items("n1", "n2"), next: "n2", previous: "<n1" }, { items: items("n1", "n2"), next: "n2", previous: "<n1" }],
    });
    const paging = createListPaging(server);
    paging.rows(photos, scope({ items: items("a"), next: "a", previous: null }));
    await paging.jump(photos, "m");
    await paging.loadMore(photos);
    paging.mark(photos, "n2");
    const fresh = scope({ items: items("a"), next: "a", previous: null });
    assert.deepEqual(ids(paging.rows(photos, fresh)), ["m1", "n1", "n2"], "nothing moves while it loads");
    const status = paging.status(photos);
    assert.equal(status.reload, "m1");
    assert.equal(status.restoring, true);
    await paging.jump(photos, status.reload);
    assert.deepEqual(server.asked, ["m", "m1", "m1"]);
    assert.deepEqual(ids(paging.rows(photos, fresh)), ["n1", "n2"]);
    assert.equal(paging.status(photos).restoring, false, "it was the last page loaded");
    assert.equal(paging.status(photos).reload, undefined);
});

test("when the marked row is gone after the refresh, the run still starts at its page", async () => {
    const server = byCursor({
        m: [{ items: items("m1", "m2"), next: "m2", previous: "<m" }, { items: items("m2"), next: "m2", previous: "<m" }],
        m2: [{ items: items("n1"), next: null, previous: "<n1" }, { items: items("n1"), next: null, previous: "<n1" }],
    });
    const paging = createListPaging(server);
    paging.rows(photos, scope({ items: items("a"), next: "a", previous: null }));
    await paging.jump(photos, "m");
    await paging.loadMore(photos);
    paging.mark(photos, "m1");
    const fresh = scope({ items: items("a"), next: "a", previous: null });
    paging.rows(photos, fresh);
    assert.equal(paging.status(photos).reload, "m");
    await paging.jump(photos, "m");
    assert.deepEqual(ids(paging.rows(photos, fresh)), ["m2"]);
    assert.equal(paging.status(photos).restoring, true, "the page after it comes back too");
    await paging.loadMore(photos);
    assert.deepEqual(ids(paging.rows(photos, fresh)), ["m2", "n1"]);
    assert.deepEqual(server.asked, ["m", "m2", "m", "m2"]);
});

test("a refresh after a jump with no row marked loads the run's first page again", async () => {
    const server = byCursor({ m: [{ items: items("m1"), next: null, previous: "<m" }, { items: items("m1"), next: null, previous: "<m" }] });
    const paging = createListPaging(server);
    paging.rows(photos, scope({ items: items("a"), next: "a", previous: null }));
    await paging.jump(photos, "m");
    paging.rows(photos, scope({ items: items("a"), next: "a", previous: null }));
    assert.equal(paging.status(photos).reload, "m");
});
