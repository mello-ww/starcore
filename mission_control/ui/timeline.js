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
