// What a window may show, what a link may open, and which permissions a page gets. The shell
// asks these functions before every navigation, new window and permission request; anything
// they do not name is refused.

export const APP_URL = "starcore://app/";
export const SERVERS_URL = "starcore://shell/servers.html";

const APP_ORIGIN = "starcore://app";

const FILE_PREFIX = "starcore://app/api/";
const URL_LIMIT = 2000;
const ROUTE = /^#\/[A-Za-z0-9_\-.~%\/]{0,300}$/;

const PERMISSIONS = new Map([
    ["app", new Set(["clipboard-sanitized-write", "fullscreen"])],
    ["file", new Set(["fullscreen"])],
    ["shell", new Set()],
]);

function parse(url) {
    if (typeof url !== "string" || url.length > URL_LIMIT) return null;
    try {
        return new URL(url);
    } catch {
        return null;
    }
}

// A window keeps to its one address: the app window to the app page (its routes live in the
// fragment), the servers window to the servers page. A file window never navigates at all.
export function mayNavigate(kind, targetUrl) {
    const url = parse(targetUrl);
    if (!url) return false;
    const page = url.href.split("#")[0];
    if (kind === "app") return page === APP_URL;
    if (kind === "shell") return url.href === SERVERS_URL;
    return false;
}

// A link that asks for a new window: a file the server serves opens in a window of its own
// (one with no bridge), a web address goes to the system's browser, the rest goes nowhere.
export function openDecision(target) {
    const url = parse(target);
    if (!url) return { action: "deny" };
    if (url.href.startsWith(FILE_PREFIX)) return { action: "file", url: url.href };
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname && !url.username && !url.password) {
        return { action: "external", url: url.href };
    }
    return { action: "deny" };
}

// Who may ask the shell to list, add, remove or open a server: the servers page itself, as
// the document of its window, and nothing framed inside it.
export function shellSender(sender) {
    return sender?.url === SERVERS_URL && sender?.isMainFrame === true;
}

// A reload keeps a window to its one address too. A page can change the address it shows
// without navigating (the history API), and reloading would then load that address: the
// window goes back to its own page instead. Returns that page's address, or null when a
// plain reload does.
export function reloadTarget(kind, currentUrl) {
    if (kind === "app") return mayNavigate("app", currentUrl) ? null : APP_URL;
    if (kind === "shell") return currentUrl === SERVERS_URL ? null : SERVERS_URL;
    return null;
}

// What a page can pile up without the person: file windows, and downloads waiting for the
// person to say where they go (each has a dialog of the system's open).
const LIMITS = new Map([
    ["fileWindows", 8],
    ["savePrompts", 3],
]);

export function withinLimit(what, count) {
    const limit = LIMITS.get(what);
    return limit !== undefined && Number.isFinite(count) && count < limit;
}

// Saving a download where the person chose, in the system's own dialog (the page asks for the
// dialog, never for a path): the app page may write the file that dialog made. The engine
// below asks for each use of a file, by the page's origin and with no window; what tells the
// save dialog's file from any other a page may hold (one picked to be opened, one kept from
// an earlier run) is that the dialog leaves it empty. `file` is what the shell knows of the
// path: `empty` (a file with nothing in it), `saved` (already let through in this run).
// So the page never writes over anything, and reading files or folders this way stays refused.
export function fileSystemAllowed(origin, details, file) {
    if (typeof origin !== "string" || (origin !== APP_ORIGIN && origin !== `${APP_ORIGIN}/`)) return false;
    if (details?.fileAccessType !== "writable" || details?.isDirectory !== false) return false;
    return file?.saved === true || file?.empty === true;
}

// Each window's designed size and the smallest it may become. The web client fits a window
// 360 pixels high (a maximised window on a 1280x400 display keeps about that much).
const SIZES = new Map([
    ["app", { width: 1280, height: 820, minWidth: 380, minHeight: 360 }],
    ["file", { width: 1000, height: 760, minWidth: 320, minHeight: 240 }],
    ["shell", { width: 560, height: 640, minWidth: 380, minHeight: 360 }],
]);

// A window opens at its designed size where the display's work area holds it, and never larger
// than that area, its minimum included; an area the system did not report changes nothing.
export function windowSize(kind, area) {
    const size = SIZES.get(kind);
    if (!size) return null;
    const fits = (value) => Number.isFinite(value) && value > 0;
    const width = fits(area?.width) ? area.width : Infinity;
    const height = fits(area?.height) ? area.height : Infinity;
    return {
        width: Math.min(size.width, width),
        height: Math.min(size.height, height),
        minWidth: Math.min(size.minWidth, width),
        minHeight: Math.min(size.minHeight, height),
    };
}

export function permissionAllowed(kind, permission) {
    return PERMISSIONS.get(kind)?.has(permission) === true;
}

// The page asks for the server to be opened in the system's browser by naming one of its own
// routes, never an address: the shell builds the address from the server it knows.
export function browserUrl(serverOrigin, route) {
    if (route === "") return `${serverOrigin}/`;
    if (typeof route !== "string" || !ROUTE.test(route)) return null;
    return `${serverOrigin}/${route}`;
}
