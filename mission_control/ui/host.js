// The host: a native shell that shows Mission Control and gives it a few things a browser does
// not (an upload's progress on its own scheme, playback controls outside the window, its own
// pages). It announces itself as window.starcoreHost; in a browser there is none, and every
// function here does nothing. This is the only place the web client looks for it.

const LENGTH_HEADER = "X-StarCore-Body-Length";
const TRANSFER_HEADER = "X-StarCore-Transfer";

const nothing = () => {};

/** The host object, or null in a browser (or when something else sits at that name). */
export function host(win = globalThis) {
    const found = win?.starcoreHost;
    if (found === null || typeof found !== "object") return null;
    return typeof found.kind === "string" && found.kind !== "" ? found : null;
}

function call(win, name, ...values) {
    const found = host(win);
    return found && typeof found[name] === "function" ? found[name](...values) : undefined;
}

function subscription(win, name, ...values) {
    const stop = call(win, name, ...values);
    return typeof stop === "function" ? stop : nothing;
}

/** The headers an upload of `file` carries for the host: its length, which the host must
 * send on to the server and cannot read from the request, and the id it reports progress by. */
export function uploadHeaders(file, id, win = globalThis) {
    if (!host(win)) return {};
    return { [LENGTH_HEADER]: String(file.size), [TRANSFER_HEADER]: id };
}

/** A new transfer id: 22 URL-safe characters from 16 random bytes. */
export function newTransferId(cryptoLike = globalThis.crypto) {
    const bytes = cryptoLike.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Calls `listener({sent, total})` as the host sends an upload's body; returns what stops it. */
export function onTransferProgress(id, listener, win = globalThis) {
    return subscription(win, "onTransferProgress", id, listener);
}

/** Tells the host what plays: `{state: "playing" | "paused" | "none", title, artist}`. */
export function reportPlayback(report, win = globalThis) {
    call(win, "reportPlayback", report);
}

/** Calls `listener(command)` for each playback command the host sends ("toggle", "next",
 * "previous"); returns what stops it. */
export function onPlaybackCommand(listener, win = globalThis) {
    return subscription(win, "onPlaybackCommand", listener);
}

/** Shows the host's own list of servers. */
export function showServers(win = globalThis) {
    call(win, "showServers");
}

/** Opens this server in the system's browser at one of Mission Control's routes. */
export function openInBrowser(route, win = globalThis) {
    call(win, "openInBrowser", route);
}
