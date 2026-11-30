// A viewer's video versions (UI contract 1.2, change 21): lighter copies of a video that its
// provider prepares, and which one plays for what the person chose on this device and the
// connection they are on. Pure: the viewer (gallery.js) owns the player and the control. The
// rule is the shared fixture's, contracts/ui/fixtures/versions.json, as on Android.

/** What the choice is stored under, among the Satellite's preferences on this device. */
export const VERSION_CHOICE_KEY = "video-version";

const ORIGINAL = "Original";

function listed(versions) {
    return Array.isArray(versions)
        ? versions.filter((entry) => entry && typeof entry === "object" && typeof entry.name === "string" && entry.name)
        : [];
}

function labelOf(entry) {
    return entry.label === undefined || entry.label === null || entry.label === "" ? entry.name : String(entry.label);
}

// a version's short side: its own, or the digits of a name this video doesn't list ("720p")
function shortOf(name, entries) {
    const entry = entries.find((candidate) => candidate.name === name);
    const short = entry ? Number(entry.short) : parseInt(name, 10);
    return Number.isFinite(short) ? short : null;
}

// what the stored choice stands for: "original", a version's name (one this video lists, or one
// another video would: digits and "p", whose short side is then read from the name), else "auto"
function known(choice, entries) {
    if (choice === "original") {
        return "original";
    }
    return typeof choice === "string" && (entries.some((entry) => entry.name === choice) || /^\d+p$/.test(choice))
        ? choice : "auto";
}

/**
 * What plays: {play, label}. `play` is a version's name, or null for the original; `label` is
 * what the control reads. Auto plays the original, or the first version ready on a metered
 * connection; a chosen version gives way to the nearest lighter one ready, then the original.
 */
export function pickVersion(choice, versions, metered) {
    const entries = listed(versions);
    const ready = entries.filter((entry) => entry.ready === true);
    const wanted = known(choice, entries);
    if (wanted === "original") {
        return { play: null, label: ORIGINAL };
    }
    if (wanted === "auto") {
        const entry = metered === true ? ready[0] : undefined;
        return { play: entry ? entry.name : null, label: `Auto · ${entry ? labelOf(entry) : ORIGINAL}` };
    }
    const exact = ready.find((entry) => entry.name === wanted);
    if (exact) {
        return { play: exact.name, label: labelOf(exact) };
    }
    const limit = shortOf(wanted, entries);
    const lighter = limit === null ? [] : ready
        .filter((entry) => Number.isFinite(Number(entry.short)) && Number(entry.short) < limit)
        .sort((a, b) => Number(b.short) - Number(a.short));
    return lighter.length ? { play: lighter[0].name, label: labelOf(lighter[0]) } : { play: null, label: ORIGINAL };
}

/**
 * What to play when a source fails, or null when nothing is left. `failed`: a version's name,
 * or null for the original. `tried`: what has already failed in this viewing (names, and
 * "original"). A version gives way to the original, the original to the first version ready.
 */
export function afterError(failed, versions, tried) {
    const gone = new Set(Array.isArray(tried) ? tried : []);
    if (failed !== null && failed !== undefined) {
        return gone.has("original") ? null : "original";
    }
    const next = listed(versions).find((entry) => entry.ready === true && !gone.has(entry.name));
    return next ? next.name : null;
}

/**
 * Whether the browser says the connection is metered: a cellular one, or one the person asked
 * to save data on. null where the browser doesn't say (most desktop browsers).
 */
export function isMetered(connection = globalThis.navigator?.connection) {
    if (!connection || typeof connection !== "object") {
        return null;
    }
    return connection.type === "cellular" || connection.saveData === true;
}

/** The control's entries: Auto, Original, then each version; one being prepared can't be chosen. */
export function versionEntries(choice, versions) {
    const entries = listed(versions);
    const stored = choice === "original" || entries.some((entry) => entry.name === choice) ? choice : "auto";
    return [
        { value: "auto", label: "Auto", note: null, disabled: false, selected: stored === "auto" },
        { value: "original", label: ORIGINAL, note: null, disabled: false, selected: stored === "original" },
        ...entries.map((entry) => ({
            value: entry.name,
            label: labelOf(entry),
            note: entry.ready === true ? null : "preparing",
            disabled: entry.ready !== true,
            selected: stored === entry.name,
        })),
    ];
}
