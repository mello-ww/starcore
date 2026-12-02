// Mission Control's own transfers screen (UI contract 1.2, change 19, client capability
// device.transfers): the downloads, shares and uploads a document's actions start, in one queue
// for the whole tab, listed per Satellite with their progress, Cancel and Retry. A document asks
// for it with `transfers: true` and supplies nothing else: the round button in the top bar's
// shared slot, the sheet it opens and every word in them are this client's. The queue itself is
// pure, the same as the app's (mobile/src/transfers/queue.ts), so the tests check it without a
// browser. It knows the contract, never a Satellite.

import { formatValue } from "./contract.js";
import { host, newTransferId, onTransferProgress, uploadHeaders } from "./host.js";
import { icon } from "./icons.js";

const FINISHED = new Set(["done", "failed", "cancelled", "skipped"]);

function message(error) {
    return (error && error.message) || String(error || "") || "the transfer failed";
}

/**
 * One queue of transfers. Each runs through `run(control)`, one at a time in the order they were
 * added, except one added with `now` (a share, which a browser only allows while the click that
 * asked for it is recent), which starts at once beside it. `control` gives the transfer its `id`,
 * `progress(received, total)` and `onCancel(fn)`, what stops it. `run` resolves once it is done -
 * `{skipped: true}` when the person declined it on the way, `{note}` for a line under its name -
 * and throws when it failed.
 *
 * An item is {id, owner, direction (download, upload), name, received, total, status (queued,
 * running, done, failed, cancelled, skipped), error, note}. The last `keep` finished ones stay
 * until cleared.
 */
export class TransferQueue {
    constructor({ keep = 30 } = {}) {
        this.items = [];
        this.keep = keep;
        this.entries = new Map();
        this.listeners = new Set();
        this.counter = 0;
    }

    subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    notify() {
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch {
                // one listener's failure never stops the others
            }
        }
    }

    /** Adds a transfer; resolves `finished` once with {status, error?, value?} - the first try's
     * end, a cancel included. A retry from the list is the person's own, and settles nothing. */
    add({ owner, direction, name, size = 0, run, now = false }) {
        this.counter += 1;
        const id = `t${this.counter}`;
        const item = {
            id, owner, direction, name: String(name || ""), received: 0,
            total: Number(size) > 0 ? Number(size) : 0, status: "queued", error: null, note: null,
        };
        let settle;
        const finished = new Promise((resolve) => {
            settle = resolve;
        });
        this.entries.set(id, { run, now: Boolean(now), settle, cancels: [], attempt: 0 });
        this.items.push(item);
        this.notify();
        this.pump();
        return { id, finished };
    }

    find(id) {
        return this.items.find((item) => item.id === id) || null;
    }

    /** What is listed for `owner` (every owner when omitted), in the order it was added. */
    list(owner) {
        return owner === undefined ? [...this.items] : this.items.filter((item) => item.owner === owner);
    }

    /** How many of `owner`'s transfers are queued or running. */
    active(owner) {
        return this.list(owner).filter((item) => !FINISHED.has(item.status)).length;
    }

    pump() {
        for (const item of this.items) {
            if (item.status === "queued" && this.entries.get(item.id).now) {
                this.start(item);
            }
        }
        const busy = this.items.some((item) => item.status === "running" && !this.entries.get(item.id).now);
        if (busy) {
            return;
        }
        const next = this.items.find((item) => item.status === "queued");
        if (next) {
            this.start(next);
        }
    }

    start(item) {
        const entry = this.entries.get(item.id);
        entry.attempt += 1;
        const attempt = entry.attempt;
        entry.cancels = [];
        item.status = "running";
        item.error = null;
        item.note = null;
        item.received = 0;
        const control = {
            id: item.id,
            progress: (received, total) => {
                if (entry.attempt !== attempt || item.status !== "running") {
                    return;
                }
                item.received = Math.max(0, Number(received) || 0);
                if (Number(total) > 0) {
                    item.total = Number(total);
                }
                this.notify();
            },
            onCancel: (fn) => {
                entry.cancels.push(fn);
            },
        };
        this.notify();
        Promise.resolve()
            .then(() => entry.run(control))
            .then(
                (value) => this.end(item, attempt, value && value.skipped ? "skipped" : "done", null, value),
                (error) => this.end(item, attempt, "failed", message(error), undefined),
            );
    }

    end(item, attempt, status, error, value) {
        const entry = this.entries.get(item.id);
        // cancelled (or retried) while it ran: that try's end is no longer what the item shows
        if (!entry || entry.attempt !== attempt || item.status !== "running") {
            return;
        }
        item.status = status;
        item.error = error;
        if (status === "done" && item.total > 0) {
            item.received = item.total;
        }
        if (value && typeof value.note === "string") {
            item.note = value.note;
        }
        entry.cancels = [];
        this.settle(entry, { status, error: error || undefined, value });
        this.trim();
        this.notify();
        this.pump();
    }

    settle(entry, outcome) {
        if (entry.settle) {
            const settle = entry.settle;
            entry.settle = null;
            settle(outcome);
        }
    }

    /** Takes a queued transfer out, or stops a running one. */
    cancel(id) {
        const item = this.find(id);
        if (!item || FINISHED.has(item.status)) {
            return false;
        }
        const entry = this.entries.get(id);
        const cancels = item.status === "running" ? entry.cancels : [];
        item.status = "cancelled";
        item.error = null;
        entry.cancels = [];
        for (const fn of cancels) {
            try {
                fn();
            } catch {
                // stopping is best effort: the item is cancelled whatever its sender does
            }
        }
        this.settle(entry, { status: "cancelled" });
        this.trim();
        this.notify();
        this.pump();
        return true;
    }

    /** Queues a failed or cancelled transfer again, as it was first asked for. */
    retry(id) {
        const item = this.find(id);
        if (!item || (item.status !== "failed" && item.status !== "cancelled")) {
            return false;
        }
        item.status = "queued";
        item.error = null;
        item.received = 0;
        this.notify();
        this.pump();
        return true;
    }

    /** Forgets `owner`'s finished transfers. */
    clear(owner) {
        this.items = this.items.filter((item) => {
            const gone = FINISHED.has(item.status) && (owner === undefined || item.owner === owner);
            if (gone) {
                this.entries.delete(item.id);
            }
            return !gone;
        });
        this.notify();
    }

    trim() {
        const finished = this.items.filter((item) => FINISHED.has(item.status));
        const extra = new Set(finished.slice(0, Math.max(0, finished.length - this.keep)).map((item) => item.id));
        if (extra.size) {
            this.items = this.items.filter((item) => !extra.has(item.id));
            extra.forEach((id) => this.entries.delete(id));
        }
    }
}

/** The queue every interface of this tab shares. */
export const transfers = new TransferQueue();

/** The line under a transfer's name. */
export function transferLine(item) {
    const size = (value) => formatValue(value, "bytes");
    switch (item.status) {
    case "queued":
        return "Waiting";
    case "running":
        if (item.total > 0) {
            const percent = Math.min(100, Math.round((item.received / item.total) * 100));
            return `${size(item.received)} of ${size(item.total)} · ${percent}%`;
        }
        return item.received > 0 ? size(item.received) : item.direction === "upload" ? "Uploading…" : "Downloading…";
    case "done":
        return item.note || (item.direction === "upload" ? "Uploaded" : "Downloaded");
    case "skipped":
        return item.note || "Kept the existing file";
    case "cancelled":
        return "Cancelled";
    default:
        return item.error ? `Failed: ${item.error}` : "Failed";
    }
}

/** How far a transfer is, from 0 to 1, or null while that isn't known. */
export function transferFraction(item) {
    if (item.status === "done") {
        return 1;
    }
    if (item.status !== "running" || !(item.total > 0)) {
        return null;
    }
    return Math.min(1, item.received / item.total);
}

/** One file to `url` as the raw body of a POST, with this session, its progress reported and
 * stoppable: `control` is a queued transfer's. Resolves `{status, payload}` for any answer.
 * Inside a host the request declares its length and an id, and its progress comes from the
 * host, which sends the body on (the request's own progress events do not fire there). */
export function sendTracked(url, file, control, { win = globalThis, Request = win.XMLHttpRequest } = {}) {
    return new Promise((resolve, reject) => {
        const request = new Request();
        const hosted = host(win) !== null;
        const id = hosted ? newTransferId() : null;
        let stopListening = () => {};
        const finish = () => {
            stopListening();
            stopListening = () => {};
        };
        request.open("POST", url);
        request.setRequestHeader("Content-Type", "application/octet-stream");
        request.setRequestHeader("Accept", "application/json");
        if (hosted) {
            for (const [name, value] of Object.entries(uploadHeaders(file, id, win))) {
                request.setRequestHeader(name, value);
            }
            stopListening = onTransferProgress(id, ({ sent, total }) => control.progress(sent, total), win);
        } else {
            request.upload.onprogress = (event) => control.progress(event.loaded, event.lengthComputable ? event.total : file.size);
        }
        request.onload = () => {
            finish();
            let payload = null;
            try {
                payload = JSON.parse(request.responseText);
            } catch {
                payload = null;
            }
            resolve({ status: request.status, payload });
        };
        request.onerror = () => {
            finish();
            reject(new Error("the upload failed"));
        };
        request.onabort = () => {
            finish();
            reject(new Error("cancelled"));
        };
        control.onCancel(() => request.abort());
        request.send(file);
    });
}

/** Fetches `url` with this session into `sink` ({write, close, abort?}), its progress reported
 * and stoppable. */
export async function fetchTracked(url, control, sink) {
    const controller = new AbortController();
    control.onCancel(() => controller.abort());
    try {
        const response = await fetch(url, { credentials: "same-origin", signal: controller.signal });
        if (!response.ok || !response.body) {
            throw new Error(`the server answered ${response.status}`);
        }
        const total = Number(response.headers.get("Content-Length")) || 0;
        const reader = response.body.getReader();
        let received = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            await sink.write(value);
            received += value.byteLength;
            control.progress(received, total);
        }
        await sink.close();
    } catch (error) {
        if (sink.abort) {
            await Promise.resolve(sink.abort()).catch(() => {});
        }
        throw error;
    }
}

/**
 * A download for the queue. Where the browser lets a page write a file the person chose (the File
 * System Access API), the person picks where it goes now, while their click is recent, and the
 * file then streams there in turn, followed and stoppable. Elsewhere it is the browser's own
 * download, listed as handed to it. Resolves false when the person closed the save dialog.
 */
export async function queueDownload(queue, owner, url, name, { win = window, fallback } = {}) {
    if (typeof win.showSaveFilePicker === "function") {
        let handle;
        try {
            handle = await win.showSaveFilePicker({ suggestedName: name });
        } catch (error) {
            if (error && error.name === "AbortError") {
                return false;
            }
            handle = null;  // refused (a blocked folder, an expired click): the browser's own download
        }
        if (handle) {
            queue.add({
                owner, direction: "download", name,
                run: async (control) => fetchTracked(url, control, await handle.createWritable()),
            });
            return true;
        }
    }
    fallback(url, name);
    queue.add({ owner, direction: "download", name, now: true, run: async () => ({ note: "Handed to the browser" }) });
    return true;
}

/** A share for the queue: fetched now, followed and stoppable, then handed to the system share
 * sheet. Resolves true once shared, false when the person closed the sheet; throws on failure. */
export async function queueShare(queue, owner, url, name, share) {
    const { finished } = queue.add({
        owner, direction: "download", name, now: true,
        run: async (control) => {
            const chunks = [];
            await fetchTracked(url, control, {
                write: (chunk) => {
                    chunks.push(chunk);
                },
                close: () => {},
            });
            const shared = await share(new Blob(chunks), name);
            return shared ? { note: "Shared" } : { skipped: true, note: "Not shared" };
        },
    });
    const outcome = await finished;
    if (outcome.status === "failed") {
        throw new Error(outcome.error);
    }
    return outcome.status === "done";
}

// ---------- the button and the sheet ----------

// each direction's glyph: the shared download arrow, and its reverse drawn here, stroked alike
const GLYPHS = {
    download: { fallback: "download" },
    upload: { fallback: "download", stroke: 2, paths: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M17 8l-5-5-5 5", "M12 3v12"] },
};

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
        node.className = className;
    }
    if (text !== undefined && text !== null) {
        node.textContent = String(text);
    }
    return node;
}

let warnsOnLeave = false;

/** Leaving the page stops what it is sending: the browser asks first while anything runs. */
function warnOnLeave(queue) {
    if (warnsOnLeave) {
        return;
    }
    warnsOnLeave = true;
    window.addEventListener("beforeunload", (event) => {
        if (queue.active() > 0) {
            event.preventDefault();
            event.returnValue = "";
        }
    });
}

/**
 * The round button for `owner`'s transfers, put in the top bar's shared slot (`#topbar-extras`)
 * before what is already there, and the sheet it opens. Returns a function that takes both away.
 */
export function mountTransfersButton({ queue = transfers, owner, title = "Transfers", slot = document.getElementById("topbar-extras") }) {
    warnOnLeave(queue);
    const button = el("button", "sc-icon-button ui-transfers-button");
    button.type = "button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.setAttribute("aria-haspopup", "dialog");
    button.appendChild(icon("download", 18) || el("span", null, "↓"));
    const badge = el("span", "ui-transfers-badge");
    button.appendChild(badge);
    let sheet = null;

    function update() {
        const active = queue.active(owner);
        button.classList.toggle("is-active", active > 0);
        badge.textContent = active > 0 ? String(active) : "";
        button.setAttribute("aria-label", active > 0 ? `${title}: ${active} in progress` : title);
    }

    button.addEventListener("click", () => {
        if (sheet) {
            return;
        }
        sheet = openTransfers({ queue, owner, title, onClose: () => {
            sheet = null;
        } });
    });
    const unsubscribe = queue.subscribe(update);
    update();
    if (slot) {
        slot.prepend(button);
    } else {
        button.classList.add("ui-transfers-floating");
        document.body.appendChild(button);
    }
    return () => {
        unsubscribe();
        if (sheet) {
            sheet.close();
        }
        button.remove();
    };
}

/** The sheet of `owner`'s transfers, drawn as the media picker's; live while it is open. */
export function openTransfers({ queue = transfers, owner, title = "Transfers", onClose = () => {} }) {
    const returnFocus = document.activeElement;
    const overlay = el("div", "ui-picker ui-transfers");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", title);
    const panel = el("div", "ui-picker-sheet ui-transfers-sheet");
    const head = el("div", "ui-picker-head");
    const heading = el("div", "ui-picker-heading");
    heading.appendChild(el("p", "ui-picker-title", title));
    const count = el("p", "ui-picker-count");
    heading.appendChild(count);
    const close = el("button", "ui-viewer-button ui-picker-close");
    close.type = "button";
    close.title = "Close";
    close.setAttribute("aria-label", "Close");
    close.appendChild(icon("x", 20) || el("span", null, "×"));
    head.append(heading, close);
    const body = el("div", "ui-picker-body");
    const list = el("div", "ui-transfers-list");
    list.setAttribute("role", "list");
    const empty = el("p", "ui-transfers-empty", "Nothing is being downloaded or uploaded here.");
    body.append(list, empty);
    const foot = el("div", "ui-picker-foot");
    const clear = el("button", "ui-pill", "Clear finished");
    clear.type = "button";
    clear.addEventListener("click", () => queue.clear(owner));
    foot.appendChild(clear);
    panel.append(head, body, foot);
    overlay.appendChild(panel);

    // a row per transfer, kept while its status stays, so its buttons never move under the pointer
    // as its progress is drawn
    const rows = new Map();

    function row(item) {
        const node = el("div", `ui-transfers-row is-${item.status}`);
        node.setAttribute("role", "listitem");
        const glyph = el("span", "ui-transfers-glyph");
        glyph.appendChild(icon(item.direction, 18, GLYPHS) || el("span", null, ""));
        const text = el("div", "ui-transfers-text");
        const line = el("p", "ui-transfers-line");
        text.append(el("p", "ui-transfers-name", item.name), line);
        const bar = el("div", "ui-transfers-bar");
        bar.setAttribute("role", "progressbar");
        bar.setAttribute("aria-label", item.name);
        bar.hidden = item.status !== "running" && item.status !== "queued";
        const fill = el("span", "ui-transfers-fill");
        bar.appendChild(fill);
        text.appendChild(bar);
        node.append(glyph, text);
        const button = (label, name, onClick) => {
            const control = el("button", "ui-viewer-button ui-transfers-action");
            control.type = "button";
            control.title = label;
            control.setAttribute("aria-label", `${label} ${item.name}`);
            control.appendChild(icon(name, 18) || el("span", null, label));
            control.addEventListener("click", onClick);
            return control;
        };
        if (item.status === "queued" || item.status === "running") {
            node.appendChild(button("Cancel", "x", () => queue.cancel(item.id)));
        } else if (item.status === "failed" || item.status === "cancelled") {
            node.appendChild(button("Retry", "rotate-ccw", () => queue.retry(item.id)));
        }
        const update = (current) => {
            line.textContent = transferLine(current);
            const fraction = transferFraction(current);
            bar.classList.toggle("is-unknown", fraction === null);
            fill.style.width = fraction === null ? "" : `${Math.round(fraction * 100)}%`;
            if (fraction === null) {
                bar.removeAttribute("aria-valuenow");
            } else {
                bar.setAttribute("aria-valuemin", "0");
                bar.setAttribute("aria-valuemax", "100");
                bar.setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
            }
        };
        update(item);
        return { node, status: item.status, update };
    }

    function draw() {
        const items = queue.list(owner);
        // what still runs or waits first, then what finished, the latest first
        const pending = items.filter((item) => !FINISHED.has(item.status));
        const finished = items.filter((item) => FINISHED.has(item.status)).reverse();
        const ordered = [...pending, ...finished];
        let moved = false;
        for (const item of ordered) {
            const kept = rows.get(item.id);
            if (kept && kept.status === item.status) {
                kept.update(item);
            } else {
                rows.set(item.id, row(item));
                moved = true;
            }
        }
        const shown = new Set(ordered.map((item) => item.id));
        for (const id of [...rows.keys()]) {
            if (!shown.has(id)) {
                rows.delete(id);
                moved = true;
            }
        }
        const nodes = ordered.map((item) => rows.get(item.id).node);
        if (moved || nodes.some((node, index) => list.children[index] !== node)) {
            const hadFocus = list.contains(document.activeElement);
            list.replaceChildren(...nodes);
            if (hadFocus && !list.contains(document.activeElement)) {
                close.focus();
            }
        }
        empty.hidden = items.length > 0;
        count.textContent = pending.length ? `${pending.length} in progress` : "";
        foot.hidden = finished.length === 0;
    }

    function finish() {
        overlay.remove();
        document.body.classList.remove("ui-viewer-open");
        document.removeEventListener("keydown", onKey, true);
        unsubscribe();
        if (returnFocus && document.contains(returnFocus)) {
            returnFocus.focus();
        }
        onClose();
    }

    function onKey(event) {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finish();
        }
    }

    const unsubscribe = queue.subscribe(draw);
    close.addEventListener("click", finish);
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) {
            finish();
        }
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    document.body.classList.add("ui-viewer-open");
    draw();
    close.focus();
    return { draw, close: finish };
}
