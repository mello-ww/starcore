// The checks on what crosses the app page's bridge: who may send, and what a message may hold.
// The page is the server's own code; it is treated as able to send anything.

import { APP_URL } from "./window-policy.js";

export const COMMANDS = Object.freeze(["toggle", "next", "previous"]);

const STATES = new Set(["playing", "paused", "none"]);
const TEXT_LIMIT = 200;
// Line breaks, control characters and the marks that reorder text, in runs, with the spaces
// around them: shown in the system's own interface, each run becomes one space.
const UNSHOWABLE = /[\s\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]+/gu;

// The app page itself, as the document of its window: not a frame inside it, not a file.
export function trustedSender(sender) {
    if (typeof sender?.url !== "string" || sender?.isMainFrame !== true) return false;
    return sender.url.split("#")[0] === APP_URL;
}

function text(value) {
    if (value === undefined) return "";
    if (typeof value !== "string") return null;
    return Array.from(value.slice(0, TEXT_LIMIT * 4).replace(UNSHOWABLE, " ").trim()).slice(0, TEXT_LIMIT).join("");
}

// A playback report as the shell shows it, or null when it is not one.
export function cleanPlayback(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    if (typeof value.state !== "string" || !STATES.has(value.state)) return null;
    const title = text(value.title);
    const artist = text(value.artist);
    if (title === null || artist === null) return null;
    return { state: value.state, title, artist };
}

// For what a page can ask again and again (open the system's browser, show the servers page):
// a gate that lets it through at most once per interval.
export function onceEvery(intervalMs, now = Date.now) {
    let last = -Infinity;
    return () => {
        const at = now();
        if (at - last < intervalMs) return false;
        last = at;
        return true;
    };
}

// Whether two cleaned playback reports say the same: the icon is only redrawn for a change.
export function samePlayback(one, other) {
    if (!one || !other) return false;
    return one.state === other.state && one.title === other.title && one.artist === other.artist;
}
