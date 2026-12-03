// What a window may show, what a link may open, and which permissions a page gets. The shell
// asks these functions before every navigation, new window and permission request; anything
// they do not name is refused.

export const APP_URL = "starcore://app/";
export const SERVERS_URL = "starcore://shell/servers.html";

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

// Saving a download where the person chose, in the system's own dialog (the page asks for the
// dialog, never for a path): the app window may write that one file. Reading files or
// folders this way, or any other window writing, stays refused.
export function fileSystemAllowed(kind, details) {
    return kind === "app" && details?.fileAccessType === "writable" && details?.isDirectory === false;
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
