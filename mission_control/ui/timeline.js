// A media-grid's timeline bar (UI contract 1.2, change 20): the stops a provider lists, and the
// arithmetic of a bar where every stop takes the same share. The Android app's
// mobile/src/satellites/ui/timeline.ts answers the same, both checked against
// contracts/ui/fixtures/timeline.json.

import { TIMELINE_STOPS } from "./contract.js";

// [{label, cursor, mark}] from the page data: a stop needs a text label, seen once (a label
// out of place opens no second stop); cursor and mark are text or null. At most `limit`.
export function readStops(value, limit = TIMELINE_STOPS) {
    if (!Array.isArray(value)) return [];
    const stops = [];
    const seen = new Set();
    for (const entry of value) {
        if (stops.length >= limit) break;
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const { label } = entry;
        if (typeof label !== "string" || seen.has(label)) continue;
        seen.add(label);
        stops.push({
            label,
            cursor: typeof entry.cursor === "string" ? entry.cursor : null,
            mark: typeof entry.mark === "string" ? entry.mark : null,
        });
    }
    return stops;
}

// The index of the stop an item's `at` names, -1 when none does.
export function stopIndex(stops, label) {
    if (typeof label !== "string") return -1;
    return stops.findIndex((stop) => stop.label === label);
}

// The stop under a point of the bar, `fraction` of its height from the top: every point leads
// to a stop. -1 without stops.
export function stopAt(count, fraction) {
    if (count <= 0) return -1;
    return Math.min(count - 1, Math.max(0, Math.floor(fraction * count)));
}

// Where the thumb sits for a stop: the middle of its share.
export function thumbFraction(count, index) {
    return (index + 0.5) / count;
}

// Whether a stop opens a stretch of equal marks (one named beside the bar).
function opensStretch(stops, index) {
    const { mark } = stops[index];
    return mark !== null && (index === 0 || stops[index - 1].mark !== mark);
}

// [{mark, offset}]: the first stop of each stretch, at its offset along a bar `height` tall,
// left out when less than `minGap` below the last one kept.
export function barMarks(stops, height, minGap = 28) {
    const marks = [];
    let last = null;
    stops.forEach((stop, index) => {
        if (!opensStretch(stops, index)) return;
        const offset = (index / stops.length) * height;
        if (last !== null && offset - last < minGap) return;
        marks.push({ mark: stop.mark, offset });
        last = offset;
    });
    return marks;
}

// Page Down / Page Up on the bar: the first stop of the next stretch (the last stop when there
// is none), or of the current stretch - of the one before when `index` already opens one.
export function markStep(stops, index, direction) {
    const opens = (at) => at === 0 || opensStretch(stops, at);
    if (direction > 0) {
        for (let at = index + 1; at < stops.length; at += 1) {
            if (opens(at)) return at;
        }
        return Math.max(0, stops.length - 1);
    }
    let at = index;
    while (at > 0 && !opens(at)) at -= 1;
    if (at < index) return at;
    at -= 1;
    while (at > 0 && !opens(at)) at -= 1;
    return Math.max(0, at);
}

// The index of a stop's first item in the loaded run, when it is known to be loaded: an item
// of that stop follows one of another stop, or opens a run that began at that stop (`opensAt`,
// its label; null when the run's start is unknown). -1 otherwise.
export function firstLoaded(labels, label, opensAt) {
    for (let index = 0; index < labels.length; index += 1) {
        if (labels[index] !== label) continue;
        if (index === 0 ? opensAt === label : labels[index - 1] !== label) return index;
    }
    return -1;
}

// How long the bar stays after the last scroll, and how long a held drag waits before it goes.
const HIDE_MS = 1500;
const STILL_MS = 250;

/**
 * The bar itself: a slider on the grid's right edge, one equal share per stop. `onSeek(index,
 * final)` is called with `final: false` while the person drags, and `true` on release, a press, a
 * key, or after holding still. The grid calls `show(index)` as it scrolls (-1 keeps the thumb
 * where it is) and `setHeight(px)` with the height the bar may take.
 * {element, show(index), setHeight(px), destroy()}
 */
export function createTimelineBar({ stops, onSeek, reducedMotion = false, document: doc = globalThis.document }) {
    const make = (tag, className) => {
        const node = doc.createElement(tag);
        node.className = className;
        return node;
    };
    const count = stops.length;
    // a holder of no height that sticks to the top of the scroller, the track hung from it
    const element = make("div", "ui-timeline");
    element.classList.toggle("is-reduced", Boolean(reducedMotion));
    const track = make("div", "ui-timeline-track");
    track.setAttribute("role", "slider");
    track.setAttribute("tabindex", "0");
    track.setAttribute("aria-label", "Timeline");
    track.setAttribute("aria-orientation", "vertical");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", String(Math.max(0, count - 1)));
    const marks = make("div", "ui-timeline-marks");
    marks.setAttribute("aria-hidden", "true");
    const thumb = make("div", "ui-timeline-thumb");
    const bubble = make("div", "ui-timeline-bubble");
    bubble.setAttribute("aria-hidden", "true");
    track.append(marks, thumb, bubble);
    element.appendChild(track);

    let height = 0;
    let current = 0;
    let dragging = null;  // {pointer, settled}: the stop a held drag last settled on
    let hideTimer = null;
    let stillTimer = null;

    function place(index) {
        current = index;
        const label = stops[index] ? stops[index].label : "";
        track.setAttribute("aria-valuenow", String(index));
        track.setAttribute("aria-valuetext", label);
        thumb.style.top = `${thumbFraction(count, index) * height}px`;
        bubble.style.top = thumb.style.top;
        bubble.textContent = label;
    }

    function drawMarks() {
        marks.replaceChildren(...barMarks(stops, height).map(({ mark, offset }) => {
            const node = make("span", "ui-timeline-mark");
            node.textContent = mark;
            node.style.top = `${offset}px`;
            return node;
        }));
    }

    function reveal() {
        element.classList.add("is-shown");
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
            if (!dragging && !element.classList.contains("is-focused") && !element.classList.contains("is-hovered")) {
                element.classList.remove("is-shown");
            }
        }, HIDE_MS);
    }

    function seek(index, final) {
        place(index);
        reveal();
        onSeek(index, final);
    }

    function stopUnder(event) {
        const box = track.getBoundingClientRect();
        return stopAt(count, box.height > 0 ? (event.clientY - box.top) / box.height : 0);
    }

    function settle() {
        clearTimeout(stillTimer);
        if (dragging && dragging.settled !== current) {
            dragging.settled = current;
            onSeek(current, true);
        }
    }

    function holdStill() {
        clearTimeout(stillTimer);
        stillTimer = setTimeout(settle, STILL_MS);
    }

    track.addEventListener("pointerdown", (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        dragging = { pointer: event.pointerId, settled: null };
        try {
            track.setPointerCapture(event.pointerId);
        } catch {
            // a pointer that is no longer down cannot be captured; the drag still follows it
        }
        element.classList.add("is-dragging");
        seek(stopUnder(event), false);
        holdStill();
    });
    track.addEventListener("pointermove", (event) => {
        if (!dragging || event.pointerId !== dragging.pointer) return;
        const index = stopUnder(event);
        if (index !== current) {
            dragging.settled = null;
            seek(index, false);
        }
        holdStill();
    });
    const release = (event) => {
        if (!dragging || event.pointerId !== dragging.pointer) return;
        settle();
        dragging = null;
        element.classList.remove("is-dragging");
        reveal();
    };
    track.addEventListener("pointerup", release);
    track.addEventListener("pointercancel", release);
    track.addEventListener("keydown", (event) => {
        const last = Math.max(0, count - 1);
        const next = {
            ArrowDown: Math.min(last, current + 1),
            ArrowUp: Math.max(0, current - 1),
            PageDown: markStep(stops, current, 1),
            PageUp: markStep(stops, current, -1),
            Home: 0,
            End: last,
        }[event.key];
        if (next === undefined || !count) return;
        event.preventDefault();
        seek(next, true);
    });
    track.addEventListener("focus", () => {
        element.classList.add("is-focused");
        reveal();
    });
    track.addEventListener("blur", () => {
        element.classList.remove("is-focused");
        reveal();
    });
    track.addEventListener("pointerenter", () => {
        element.classList.add("is-hovered");
        reveal();
    });
    track.addEventListener("pointerleave", () => {
        element.classList.remove("is-hovered");
        reveal();
    });

    place(0);
    return {
        element,
        /** The stop at the top of the screen (-1: none known), and the bar comes into view -
         * unless `quiet` (the grid was drawn again, nothing scrolled). */
        show(index, { quiet = false } = {}) {
            if (!dragging && index >= 0 && index < count) place(index);
            if (!quiet) reveal();
        },
        setHeight(px) {
            height = Math.max(0, px);
            track.style.height = `${height}px`;
            place(current);
            drawMarks();
        },
        destroy() {
            clearTimeout(hideTimer);
            clearTimeout(stillTimer);
            element.remove();
        },
    };
}
