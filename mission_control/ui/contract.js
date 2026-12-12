// StarCore UI contract 1.2 - Mission Control's side of the shared rules:
// bindings, route templates, route safety, formats and compatibility.
// Pure functions, no DOM, so contracts/ui/tests/web.test.mjs can check them
// against the same fixtures the Engine and the Android app use.
// See docs/reference/ui-contract.md. Nothing here ever evaluates code from a document.

export const CONTRACT_NAME = "starcore.ui";
export const MAJOR = 1;
export const MINOR = 2;

// change 20: a natural media-grid clamps each item's ratio (width / height) to this range, and a
// timeline holds at most this many stops (the shared vocabulary's media_grid_ratio and limit)
export const RATIO_RANGE = [0.5, 2.4];
export const TIMELINE_STOPS = 600;

export const BLOCK_TYPES = new Set([
    "heading", "text", "field", "metric", "card", "list", "button",
    "toggle", "slider", "form", "file-browser",
    // 1.1
    "chart", "table", "choice", "status", "code",
    // 1.2
    "image", "media-list", "media-grid", "search", "map", "breadcrumb", "actions", "dropdown", "openers",
]);
export const FORMATS = new Set([
    "text", "number", "integer", "percent", "bytes", "duration",
    // 1.1
    "bitrate", "byterate", "date", "time", "datetime", "relative",
]);
export const TONES = new Set(["neutral", "ok", "warn", "danger"]);
export const FORM_FIELD_KINDS = new Set(["text", "number", "select", "toggle",
    // 1.2
    "rows"]);
// what a protected document's action may ask this client to prompt for (1.2, ui/secrets.js)
export const SECRET_KINDS = new Set(["pin", "recovery-key"]);
export const ICONS = new Set([
    "activity", "box", "camera", "check", "circle", "clock", "cpu", "file", "file-text",
    "folder", "grid", "hard-drive", "home", "image", "info", "layers", "list", "lock",
    "music", "plus", "settings", "sliders", "star", "zap",
    // 1.2
    "chevron-left", "chevron-right", "download", "edit-2", "heart", "map-pin", "play", "rotate-ccw", "search",
    "share-2", "trash-2", "x",
]);
// device features this client offers a document beyond its blocks: the shared audio host
// (mission_control/media/), which the play action plays through
// and the media picker (ui/picker.js), which the pick action chooses through; the audio host
// also applies every playback and player preference a block's requires may name (gapless,
// crossfade, the player's theme, density and visualizer); and its own transfers screen
// (ui/transfers.js), which a document's `transfers` asks for
export const CLIENT_CAPABILITIES = new Set([
    "device.transfers", "media.audio", "media.audio-crossfade", "media.audio-density", "media.audio-gapless",
    "media.audio-theme", "media.audio-visualizer", "media.picker",
]);
// Satellite capabilities this client has a shared block for, and the
// protocol versions it speaks
export const CAPABILITY_VERSIONS = {
    "files.browse": [1], "files.open": [1], "audio.library": [1], "media.gallery": [1], "media.vault": [1],
};
// what a files.open provider's types cover (1.2, change 16), as the shared vocabulary's file_kinds
export const FILE_KINDS = {
    image: [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif", ".avif", ".tif", ".tiff"],
    video: [".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi"],
    audio: [".mp3", ".flac", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".wav", ".wma", ".aif", ".aiff", ".alac"],
};
// what a protected document (1.2) may name, and the operations its gate (ui/vault.js) calls
export const PROTECTED_CAPABILITIES = { "media.vault": ["status", "unlock", "lock", "keep"] };
// what the sync action (1.2) opens: {Satellite capability: the client capability that is the
// client's own screen for it}. A browser can't back a device up in the background, keep tracks
// on the device or delete the device's media, so Mission Control offers none of them and hides
// the control
export const SYNC_CAPABILITIES = {
    "media.sync": "device.media-sync", "audio.library": "media.audio-offline", "media.cleanup": "device.media-cleanup",
};

const RESERVED_SEGMENTS = new Set(["assets", "enable", "disable", "reload", "ui"]);
const FIRST_SEGMENT = /^[A-Za-z0-9_-]+$/;
const SEGMENT = /^[A-Za-z0-9_.~%-]+$/;
const QUERY = /^[A-Za-z0-9_.~%&=+-]*$/;
const CONTRACT_PATTERN = /^starcore\.ui\/(\d+)\.(\d+)$/;

export function parseContract(value) {
    const match = typeof value === "string" ? CONTRACT_PATTERN.exec(value) : null;
    return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}

/** null when this client can render the document, else why not. */
export function checkDocument(document) {
    if (!document || typeof document !== "object" || Array.isArray(document)) {
        return "The interface description must be an object.";
    }
    const version = parseContract(document.contract);
    if (!version) {
        return "The interface description has no valid contract version.";
    }
    if (version.major !== MAJOR) {
        return `This interface needs ${document.contract}; this Mission Control renders ${CONTRACT_NAME}/${MAJOR}.x.`;
    }
    const pages = document.pages;
    if (!pages || typeof pages !== "object" || Array.isArray(pages) || Object.keys(pages).length === 0) {
        return "The interface description has no pages.";
    }
    if (!Object.hasOwn(pages, document.entry)) {
        return "The interface description's entry page is missing.";
    }
    if (document.protected !== undefined) {
        // a store this client unlocks first: only one it knows how to unlock, and one that keeps
        // nothing of itself outside it
        const capability = document.protected && document.protected.capability;
        if (!Object.hasOwn(PROTECTED_CAPABILITIES, String(capability))) {
            return "This interface is protected by something this Mission Control can't unlock.";
        }
        if (document.widgets !== undefined) {
            return "A protected interface has no widgets.";
        }
        if (Object.values(pages).some((page) => page && typeof page === "object" && page.offline !== undefined)) {
            return "A protected interface keeps nothing offline.";
        }
    }
    if (document.icons !== undefined && !knownIcons(document.icons)) {
        return "This interface ships icons this Mission Control can't draw.";
    }
    // secrets and reveal (1.2): this client's own prompts, only for a store it unlocks, and only
    // for what it knows how to ask
    for (const action of routeActions(document)) {
        if ((action.secrets !== undefined || action.reveal !== undefined) && document.protected === undefined) {
            return "This interface asks for a secret, but isn't protected.";
        }
        if (action.secrets !== undefined && !knownSecrets(action.secrets)) {
            return "This interface asks for a secret this Mission Control doesn't know how to ask for.";
        }
    }
    return null;
}

// a Satellite's own icons (1.2, contract change 5), which the Engine adds to the document it
// serves: a name of their own, a shared fallback, and path data of absolute M, L, C and Z only,
// which this client strokes in its own colour. It never reads an SVG
const OWN_ICON_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const ICON_NUMBER = "-?\\d+(?:\\.\\d+)?";
const ICON_PAIR = `${ICON_NUMBER} ${ICON_NUMBER}`;
export const ICON_PATH = new RegExp(`^M${ICON_PAIR}(?:[ML]${ICON_PAIR}|C${ICON_PAIR} ${ICON_PAIR} ${ICON_PAIR}|Z)*$`);
const ICON_LIMITS = { icons: 64, paths: 32, bytes: 8192 };

/** Whether a document's `icons` table is one this client can draw. */
export function knownIcons(icons) {
    if (!icons || typeof icons !== "object" || Array.isArray(icons)) {
        return false;
    }
    const entries = Object.entries(icons);
    if (entries.length > ICON_LIMITS.icons) {
        return false;
    }
    return entries.every(([name, entry]) => {
        if (!OWN_ICON_NAME.test(name) || ICONS.has(name) || !entry || typeof entry !== "object" || Array.isArray(entry)) {
            return false;
        }
        if (Object.keys(entry).some((key) => !["fallback", "stroke", "paths"].includes(key)) || !ICONS.has(entry.fallback)) {
            return false;
        }
        if (entry.paths === undefined && entry.stroke === undefined) {
            return true;
        }
        return typeof entry.stroke === "number" && entry.stroke >= 0.5 && entry.stroke <= 3
            && Array.isArray(entry.paths) && entry.paths.length > 0 && entry.paths.length <= ICON_LIMITS.paths
            && entry.paths.every((d) => typeof d === "string" && d.length <= ICON_LIMITS.bytes && ICON_PATH.test(d));
    });
}

/** Whether every entry of an action's `secrets` is a kind this client asks for. */
export function knownSecrets(secrets) {
    return Boolean(secrets) && typeof secrets === "object" && !Array.isArray(secrets)
        && Object.keys(secrets).length > 0
        && Object.values(secrets).every((secret) => secret && typeof secret === "object" && SECRET_KINDS.has(secret.kind));
}

/** Every route action of a document ({route, ...}), wherever it is. */
function routeActions(node, found = []) {
    if (Array.isArray(node)) {
        node.forEach((item) => routeActions(item, found));
    } else if (node && typeof node === "object") {
        if (typeof node.route === "string" && (node.secrets !== undefined || node.reveal !== undefined)) {
            found.push(node);
        }
        Object.values(node).forEach((value) => routeActions(value, found));
    }
    return found;
}

/** Whether this client offers every client capability a block's requires names (1.2, change
 * 14): a block it can't serve is left out, as Developer Mode leaves out a developer block. */
export function servesBlock(block) {
    const names = block && block.requires && Array.isArray(block.requires.client) ? block.requires.client : [];
    return names.every((name) => CLIENT_CAPABILITIES.has(name));
}

/** What a document needs that this client or this server can't give it. */
export function missingRequirements(requires, providers) {
    const missing = [];
    for (const name of (requires && requires.client) || []) {
        if (!CLIENT_CAPABILITIES.has(name)) {
            missing.push({ kind: "client", name });
        }
    }
    for (const name of (requires && requires.capabilities) || []) {
        if (!findProvider(providers, name)) {
            missing.push({ kind: "capability", name });
        }
    }
    return missing;
}

/** The first enabled Satellite that provides `name` in a protocol version
 * this client speaks, from GET /api/catalog's capabilities - or null. */
/** Whether a document asks for this client's own transfers screen (1.2, change 19): its
 * `transfers`, never in a protected document, which lists nothing of itself outside it. */
export function offersTransfers(document) {
    return Boolean(document && document.transfers === true && document.protected === undefined
        && CLIENT_CAPABILITIES.has("device.transfers"));
}

/** Whether this client has the screen a sync action (1.2) opens: the client capability
 * SYNC_CAPABILITIES names for its Satellite capability. */
export function canOpenSync(action) {
    const capability = action && action.sync && typeof action.sync === "object" ? action.sync.capability : undefined;
    if (typeof capability !== "string" || !Object.hasOwn(SYNC_CAPABILITIES, capability)) {
        return false;
    }
    return CLIENT_CAPABILITIES.has(SYNC_CAPABILITIES[capability]);
}

export function findProvider(providers, name) {
    const versions = CAPABILITY_VERSIONS[name] || [];
    const candidates = (providers && providers[name]) || [];
    return candidates.find((entry) => entry.enabled && versions.includes(entry.version)) || null;
}

/** ".jpg" for "/a/b/Beach.JPG"; "" for a name without one (or a dot file). */
export function fileExtension(path) {
    if (typeof path !== "string") {
        return "";
    }
    const name = path.split(/[\\/]/).pop();
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** The enabled files.open providers (1.2, change 16) that open the file at `path`: those whose
 * extensions, else their types' file_kinds, hold its extension - in the catalog's order. */
export function openersFor(providers, path) {
    const extension = fileExtension(path);
    if (!extension) {
        return [];
    }
    const versions = CAPABILITY_VERSIONS["files.open"];
    return ((providers && providers["files.open"]) || []).filter((entry) => {
        if (!entry || !entry.enabled || !versions.includes(entry.version)
                || !entry.operations || typeof entry.operations.open !== "string") {
            return false;
        }
        const opens = Array.isArray(entry.extensions) ? entry.extensions
            : (Array.isArray(entry.types) ? entry.types : []).flatMap((kind) => FILE_KINDS[kind] || []);
        return opens.includes(extension);
    });
}

/** The files.browse provider that can show a path's folder (the locate action, change 16). */
export function locateProvider(providers) {
    const provider = findProvider(providers, "files.browse");
    return provider && provider.operations && typeof provider.operations.locate === "string" ? provider : null;
}

const OPENED_PAGE = /^[a-z][a-z0-9_-]{0,47}$/;

/** What an opener or locate answered, {page, params}, as a section of the provider's interface -
 * null unless page is a page id and every param a string (change 16): the client never opens
 * anything else. */
export function openedSection(answer) {
    if (!answer || typeof answer !== "object" || typeof answer.page !== "string" || !OPENED_PAGE.test(answer.page)) {
        return null;
    }
    const params = answer.params === undefined ? {} : answer.params;
    if (!params || typeof params !== "object" || Array.isArray(params)
            || !Object.values(params).every((value) => typeof value === "string")) {
        return null;
    }
    const query = new URLSearchParams(params).toString();
    return query ? `${answer.page}?${query}` : answer.page;
}

function lookup(root, path) {
    let value = root;
    for (const segment of path) {
        if (value === null || value === undefined || typeof value !== "object") {
            return null;
        }
        value = Object.hasOwn(value, segment) ? value[segment] : null;
    }
    return value === undefined ? null : value;
}

function resolveString(expression, context) {
    if (!expression.startsWith("$")) {
        return expression;
    }
    if (expression.startsWith("$$")) {
        return expression.slice(1);
    }
    if (expression === "$") {
        return context.data === undefined ? null : context.data;
    }
    if (expression === "$value") {
        return context.value === undefined ? null : context.value;
    }
    const roots = {
        "$.": "data", "$page.": "page", "$params.": "params", "$form.": "form", "$state.": "state", "$sources.": "sources",
        // 1.2: inside a value that is an object (a map's viewport: $value.bbox, $value.zoom)
        "$value.": "value",
    };
    for (const [prefix, key] of Object.entries(roots)) {
        if (expression.startsWith(prefix)) {
            return lookup(context[key], expression.slice(prefix.length).split("."));
        }
    }
    return null;
}

/** A binding (or any literal, nested object or array) resolved against
 * {data, page, params, value, form, state, sources}. Plain lookups only -
 * no expressions. */
export function resolve(expression, context) {
    if (typeof expression === "string") {
        return resolveString(expression, context);
    }
    if (Array.isArray(expression)) {
        return expression.map((item) => resolve(item, context));
    }
    if (expression && typeof expression === "object") {
        return Object.fromEntries(Object.entries(expression).map(([key, item]) => [key, resolve(item, context)]));
    }
    return expression;
}

/** A value encoded for a route: encodeURIComponent, which leaves ! ' ( ) *
 * as they are, with those encoded too, so a name such as "photo (1).jpg"
 * stays within the characters a route may hold (isSafeRoute). */
export function encodeRouteValue(value) {
    return encodeURIComponent(String(value))
        .replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** "items/{$params.id}" -> "items/item%207": each placeholder is a binding,
 * always URL-encoded, so a value can never add a path segment of its own. */
export function resolveTemplate(template, context) {
    return String(template).replace(/\{([^{}]*)\}/g, (_, expression) => {
        const value = resolve(expression, context);
        return value === null || value === undefined ? "" : encodeRouteValue(value);
    });
}

// a viewer field's link (change 15): scheme and host fixed, before any binding
const HREF = /^(https?:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*(?::[0-9]{1,5})?)\/[^\s\\]*$/;

/** A viewer field's `href` as an address, or null: its bindings URL-encoded, and only when it
 * stays on the scheme and host the document wrote itself. */
export function resolveLink(template, context) {
    if (typeof template !== "string" || template.length > 2048) {
        return null;
    }
    const start = HREF.exec(template);
    if (!start) {
        return null;
    }
    const address = resolveTemplate(template, context);
    try {
        return new URL(address).origin === new URL(`${start[1]}/`).origin ? address : null;
    } catch {
        return null;
    }
}

/** Whether a resolved route stays beneath its Satellite - never a Core
 * endpoint, another Satellite or another host. */
export function isSafeRoute(route) {
    if (typeof route !== "string" || route === "") {
        return false;
    }
    const question = route.indexOf("?");
    const path = question === -1 ? route : route.slice(0, question);
    if (question !== -1 && !QUERY.test(route.slice(question + 1))) {
        return false;
    }
    const segments = path.split("/");
    if (!FIRST_SEGMENT.test(segments[0]) || RESERVED_SEGMENTS.has(segments[0])) {
        return false;
    }
    return segments.slice(1).every((segment) => segment !== "" && segment !== "." && segment !== ".."
        && SEGMENT.test(segment));
}

export function isVisible(value) {
    if (Array.isArray(value)) {
        return value.length > 0;
    }
    return Boolean(value);
}

export function toneOf(value) {
    return TONES.has(value) ? value : "neutral";
}

function trimNumber(value, digits) {
    return String(Number(value.toFixed(digits)));
}

function scaled(value, units, base) {
    let index = 0;
    let amount = value;
    while (Math.abs(amount) >= base && index < units.length - 1) {
        amount /= base;
        index += 1;
    }
    return `${index === 0 ? Math.round(amount) : trimNumber(amount, 1)} ${units[index]}`;
}

function duration(seconds) {
    const total = Math.round(seconds);
    const parts = [[86400, "d"], [3600, "h"], [60, "m"], [1, "s"]];
    for (let index = 0; index < parts.length; index += 1) {
        const [size, unit] = parts[index];
        if (total >= size || size === 1) {
            const whole = Math.floor(total / size);
            const rest = index < parts.length - 1 ? Math.floor((total % size) / parts[index + 1][0]) : 0;
            return rest ? `${whole}${unit} ${rest}${parts[index + 1][1]}` : `${whole}${unit}`;
        }
    }
    return `${total}s`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function moment(seconds, format, utc) {
    const date = new Date(seconds * 1000);
    const hours = utc ? date.getUTCHours() : date.getHours();
    const minutes = utc ? date.getUTCMinutes() : date.getMinutes();
    const clock = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
    const day = `${utc ? date.getUTCDate() : date.getDate()} ${MONTHS[utc ? date.getUTCMonth() : date.getMonth()]} `
        + `${utc ? date.getUTCFullYear() : date.getFullYear()}`;
    return format === "time" ? clock : format === "date" ? day : `${day}, ${clock}`;
}

function relative(seconds, now) {
    const difference = now - seconds;
    const size = Math.abs(difference);
    if (size < 10) {
        return "just now";
    }
    const amount = size < 60 ? `${Math.floor(size)}s`
        : size < 3600 ? `${Math.floor(size / 60)} min`
            : size < 86400 ? `${Math.floor(size / 3600)} h`
                : `${Math.floor(size / 86400)} d`;
    return difference > 0 ? `${amount} ago` : `in ${amount}`;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];
const BIT_UNITS = ["b/s", "kb/s", "Mb/s", "Gb/s", "Tb/s"];

/** A value as display text - see "Formats" in docs/reference/ui-contract.md.
 * `options.utc` and `options.now` (epoch seconds) exist for the tests. */
export function formatValue(value, format = "text", unit, options = {}) {
    const numeric = typeof value === "number" && Number.isFinite(value);
    let text;
    if (value === null || value === undefined) {
        return "—";
    } else if (typeof value === "boolean") {
        text = value ? "Yes" : "No";
    } else if (typeof value === "object") {
        return "—";
    } else if (!numeric) {
        text = String(value);
    } else if (format === "integer") {
        text = String(Math.round(value));
    } else if (format === "percent") {
        return `${trimNumber(value, 1)}%`;
    } else if (format === "bytes") {
        return scaled(value, BYTE_UNITS, 1024);
    } else if (format === "byterate") {
        return `${scaled(value, BYTE_UNITS, 1024)}/s`;
    } else if (format === "bitrate") {
        return scaled(Math.max(value, 0) * 8, BIT_UNITS, 1000);
    } else if (format === "duration") {
        return duration(value);
    } else if (format === "time" || format === "date" || format === "datetime") {
        return moment(value, format, Boolean(options.utc));
    } else if (format === "relative") {
        return relative(value, typeof options.now === "number" ? options.now : Date.now() / 1000);
    } else {
        text = trimNumber(value, 2);
    }
    return unit ? `${text} ${unit}` : text;
}
