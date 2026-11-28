// The transfers screen (UI contract 1.2, change 19), Mission Control's side: the queue every
// interface of a tab shares - one transfer at a time, a share at once, Cancel and Retry, the last
// finished ones kept - the line under each, and the download, share and upload actions through
// it. The button and the sheet themselves are checked in the browser.
import assert from "node:assert/strict";
import test from "node:test";

import { offersTransfers } from "../ui/contract.js";
import { TransferQueue, queueDownload, queueShare, transferFraction, transferLine } from "../ui/transfers.js";
import { queuedUpload, runUploads, uploadReport } from "../ui/upload.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A transfer whose end the test decides: resolve(value) or reject(error), its control kept. */
function held() {
    const job = { control: null, cancelled: 0 };
    job.run = (control) => new Promise((resolve, reject) => {
        job.control = control;
        job.resolve = resolve;
        job.reject = reject;
        control.onCancel(() => {
            job.cancelled += 1;
            reject(new Error("cancelled"));
        });
    });
    return job;
}

test("a document offers the transfers screen only with transfers: true, and never a protected one", () => {
    assert.equal(offersTransfers({ transfers: true }), true);
    assert.equal(offersTransfers({ transfers: false }), false);
    assert.equal(offersTransfers({}), false);
    assert.equal(offersTransfers(null), false);
    assert.equal(offersTransfers({ transfers: true, protected: { capability: "any.store" } }), false);
});

test("transfers run one at a time, in the order they were added", async () => {
    const queue = new TransferQueue();
    const first = held();
    const second = held();
    const a = queue.add({ owner: "One", direction: "download", name: "a.bin", run: first.run });
    queue.add({ owner: "One", direction: "upload", name: "b.bin", size: 10, run: second.run });
    await tick();
    assert.deepEqual(queue.list("One").map((item) => item.status), ["running", "queued"]);
    assert.equal(queue.active("One"), 2);
    assert.equal(second.control, null);

    first.control.progress(5, 20);
    assert.equal(queue.find(a.id).received, 5);
    assert.equal(queue.find(a.id).total, 20);
    first.resolve({});
    assert.deepEqual(await a.finished, { status: "done", error: undefined, value: {} });
    await tick();
    assert.deepEqual(queue.list("One").map((item) => item.status), ["done", "running"]);
    assert.equal(queue.find(a.id).received, 20);
    assert.notEqual(second.control, null);
});

test("a share starts at once beside what runs, and each owner sees only its own", async () => {
    const queue = new TransferQueue();
    const running = held();
    const share = held();
    queue.add({ owner: "One", direction: "download", name: "a", run: running.run });
    queue.add({ owner: "Two", direction: "download", name: "b", run: share.run, now: true });
    await tick();
    assert.notEqual(share.control, null);
    assert.deepEqual(queue.list("Two").map((item) => item.name), ["b"]);
    assert.equal(queue.active("One"), 1);
    assert.equal(queue.active(), 2);
});

test("cancelling stops a running transfer, takes a queued one out, and lets the next start", async () => {
    const queue = new TransferQueue();
    const first = held();
    const second = held();
    const third = held();
    const a = queue.add({ owner: "One", direction: "download", name: "a", run: first.run });
    const b = queue.add({ owner: "One", direction: "download", name: "b", run: second.run });
    const c = queue.add({ owner: "One", direction: "download", name: "c", run: third.run });
    await tick();
    assert.equal(queue.cancel(b.id), true);
    assert.equal(second.control, null);
    assert.equal(queue.cancel(a.id), true);
    assert.equal(first.cancelled, 1);
    assert.deepEqual(await a.finished, { status: "cancelled" });
    assert.deepEqual(await b.finished, { status: "cancelled" });
    await tick();
    assert.notEqual(third.control, null);
    // the stopped try's own end changes nothing now
    first.control.progress(99, 100);
    assert.equal(queue.find(a.id).received, 0);
    assert.equal(queue.find(a.id).status, "cancelled");
    assert.equal(queue.cancel(a.id), false);
    assert.equal(queue.find(c.id).status, "running");
});

test("a failure keeps its reason, and Retry queues it again as it was first asked for", async () => {
    const queue = new TransferQueue();
    let tries = 0;
    const a = queue.add({
        owner: "One", direction: "upload", name: "a", run: async () => {
            tries += 1;
            if (tries === 1) {
                throw new Error("the server answered 500");
            }
            return {};
        },
    });
    assert.deepEqual(await a.finished, { status: "failed", error: "the server answered 500", value: undefined });
    assert.equal(transferLine(queue.find(a.id)), "Failed: the server answered 500");
    assert.equal(queue.retry(a.id), true);
    await tick();
    await tick();
    assert.equal(tries, 2);
    assert.equal(queue.find(a.id).status, "done");
    assert.equal(queue.retry(a.id), false);
});

test("a declined step is skipped, a note is kept, and the finished ones are trimmed and cleared", async () => {
    const queue = new TransferQueue({ keep: 2 });
    const skipped = queue.add({ owner: "One", direction: "upload", name: "a", run: async () => ({ skipped: true }) });
    assert.equal((await skipped.finished).status, "skipped");
    assert.equal(transferLine(queue.find(skipped.id)), "Kept the existing file");
    const noted = queue.add({ owner: "One", direction: "download", name: "b", run: async () => ({ note: "Handed to the browser" }) });
    await noted.finished;
    assert.equal(transferLine(queue.find(noted.id)), "Handed to the browser");
    const third = queue.add({ owner: "Two", direction: "download", name: "c", run: async () => ({}) });
    await third.finished;
    assert.deepEqual(queue.list().map((item) => item.name), ["b", "c"]);
    queue.clear("Two");
    assert.deepEqual(queue.list().map((item) => item.name), ["b"]);
    queue.clear();
    assert.deepEqual(queue.list(), []);
});

test("the line and the bar say how far a transfer is", () => {
    const base = { direction: "download", received: 0, total: 0, error: null, note: null };
    assert.equal(transferLine({ ...base, status: "queued" }), "Waiting");
    assert.equal(transferLine({ ...base, status: "running" }), "Downloading…");
    assert.equal(transferLine({ ...base, direction: "upload", status: "running" }), "Uploading…");
    assert.equal(transferLine({ ...base, status: "running", received: 512, total: 2048 }), "512 B of 2 KB · 25%");
    assert.equal(transferLine({ ...base, status: "done" }), "Downloaded");
    assert.equal(transferLine({ ...base, direction: "upload", status: "done" }), "Uploaded");
    assert.equal(transferLine({ ...base, status: "cancelled" }), "Cancelled");
    assert.equal(transferFraction({ ...base, status: "running", received: 1, total: 4 }), 0.25);
    assert.equal(transferFraction({ ...base, status: "running" }), null);
    assert.equal(transferFraction({ ...base, status: "queued", total: 4 }), null);
    assert.equal(transferFraction({ ...base, status: "done" }), 1);
});

function streamed(chunks, headers = {}) {
    return async () => new Response(new ReadableStream({
        start(controller) {
            chunks.forEach((chunk) => controller.enqueue(new TextEncoder().encode(chunk)));
            controller.close();
        },
    }), { status: 200, headers });
}

test("a download goes where the person chose, streamed and followed; without that, to the browser", async (t) => {
    const original = globalThis.fetch;
    t.after(() => {
        globalThis.fetch = original;
    });
    globalThis.fetch = streamed(["abc", "de"], { "Content-Length": "5" });
    const written = [];
    let closed = false;
    const win = {
        showSaveFilePicker: async ({ suggestedName }) => {
            assert.equal(suggestedName, "a.txt");
            return { createWritable: async () => ({ write: (chunk) => written.push(chunk.byteLength), close: () => { closed = true; } }) };
        },
    };
    const queue = new TransferQueue();
    assert.equal(await queueDownload(queue, "One", "/api/x", "a.txt", { win, fallback: () => assert.fail() }), true);
    await tick();
    await tick();
    await tick();
    const [item] = queue.list("One");
    assert.equal(item.status, "done");
    assert.equal(item.total, 5);
    assert.deepEqual(written, [3, 2]);
    assert.equal(closed, true);

    // the save dialog closed: nothing is listed
    const closedDialog = { showSaveFilePicker: async () => { throw Object.assign(new Error("closed"), { name: "AbortError" }); } };
    assert.equal(await queueDownload(queue, "One", "/api/x", "b.txt", { win: closedDialog, fallback: () => assert.fail() }), false);
    assert.equal(queue.list("One").length, 1);

    // no such API: the browser's own download, listed as handed to it
    const handed = [];
    assert.equal(await queueDownload(queue, "One", "/api/y", "c.txt", { win: {}, fallback: (url, name) => handed.push([url, name]) }), true);
    await tick();
    assert.deepEqual(handed, [["/api/y", "c.txt"]]);
    assert.equal(transferLine(queue.list("One")[1]), "Handed to the browser");
});

test("a share is fetched at once, then handed over; a closed sheet is not an error", async (t) => {
    const original = globalThis.fetch;
    t.after(() => {
        globalThis.fetch = original;
    });
    globalThis.fetch = streamed(["xyz"]);
    const queue = new TransferQueue();
    const shared = [];
    assert.equal(await queueShare(queue, "One", "/api/z", "z.jpg", async (blob, name) => {
        shared.push([await blob.text(), name]);
        return true;
    }), true);
    assert.deepEqual(shared, [["xyz", "z.jpg"]]);
    assert.equal(await queueShare(queue, "One", "/api/z", "z.jpg", async () => false), false);
    assert.equal(transferLine(queue.list("One")[1]), "Not shared");

    globalThis.fetch = async () => new Response("no", { status: 404 });
    await assert.rejects(queueShare(queue, "One", "/api/z", "z.jpg", async () => true), /answered 404/);
});

test("uploads through the queue: every file listed at once, sent in turn, a cancel reported", async () => {
    const queue = new TransferQueue();
    const sends = [];
    const sendTracked = (url, file, control) => new Promise((resolve, reject) => {
        sends.push({ url, name: file.name, control, resolve });
        control.onCancel(() => reject(new Error("cancelled")));
    });
    const action = { route: "upload?name={$value.name}" };
    const files = [{ name: "a.txt", size: 1 }, { name: "b.txt", size: 2 }, { name: "c.txt", size: 3 }];
    const running = runUploads(files, action, {
        url: (template, value) => `/api/satellites/Any/${template.replace("{$value.name}", value.name)}`,
        confirm: async () => true,
        queue: queuedUpload(queue, "Any", sendTracked),
    });
    await tick();
    assert.deepEqual(queue.list("Any").map((item) => [item.name, item.status, item.total]),
        [["a.txt", "running", 1], ["b.txt", "queued", 2], ["c.txt", "queued", 3]]);
    assert.equal(sends.length, 1);
    sends[0].control.progress(1, 1);
    sends[0].resolve({ status: 201, payload: {} });
    await tick();
    await tick();
    queue.cancel(queue.list("Any")[1].id);
    await tick();
    await tick();
    assert.equal(sends.length, 3);
    assert.equal(sends[2].name, "c.txt");
    sends[2].resolve({ status: 500, payload: { error: "disk full" } });
    const result = await running;
    assert.deepEqual(result, { uploaded: ["a.txt"], skipped: [], failed: [{ name: "c.txt", error: "disk full" }], cancelled: ["b.txt"] });
    assert.equal(uploadReport(result).text, "Uploaded 1 of 3 files. Cancelled b.txt. Could not upload c.txt (disk full).");
});

test("an upload retried from the transfers screen asks its conflict again and lets the page refresh", async () => {
    const queue = new TransferQueue();
    const answers = [{ status: 500, payload: null }, { status: 409, payload: {} }, { status: 200, payload: {} }];
    const sent = [];
    let asked = 0;
    let refreshed = 0;
    const result = await runUploads([{ name: "a.txt", size: 1 }], {
        route: "upload?name={$value.name}",
        conflict: { confirm: "Replace it?", route: "upload?name={$value.name}&overwrite=1" },
    }, {
        url: (template, value) => `/${template.replace("{$value.name}", value.name)}`,
        confirm: async () => {
            asked += 1;
            return true;
        },
        queue: queuedUpload(queue, "Any", async (url) => {
            sent.push(url);
            return answers.shift();
        }, { onRetried: () => { refreshed += 1; } }),
    });
    assert.deepEqual(result.failed, [{ name: "a.txt", error: "the server answered 500" }]);
    queue.retry(queue.list("Any")[0].id);
    for (let index = 0; index < 6; index += 1) {
        await tick();
    }
    assert.deepEqual(sent, ["/upload?name=a.txt", "/upload?name=a.txt", "/upload?name=a.txt&overwrite=1"]);
    assert.equal(asked, 1);
    assert.equal(refreshed, 1);
    assert.equal(queue.list("Any")[0].status, "done");
});
