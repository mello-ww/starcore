// The shell's windows, and the policy every one of them is held to. Three kinds exist: the
// app window (a server's web client), a file window (a file of that server, opened beside it,
// with no bridge), and the servers window (the shell's own page). A window of any other
// origin is closed as soon as it appears.

import path from "node:path";
import { fileURLToPath } from "node:url";

import { BrowserWindow, app, dialog, session, shell, webContents } from "electron";

import { activeServer, partitionFor } from "../core/servers.js";
import { closeAction } from "../core/tray-model.js";
import { onceEvery, samePlayback } from "../core/bridge-rules.js";
import { APP_URL, SERVERS_URL, fileSystemAllowed, mayNavigate, openDecision, permissionAllowed } from "../core/window-policy.js";
import { serveBridge } from "./bridge.js";
import { handleFor } from "./scheme.js";
import { createTray } from "./tray.js";

const SHELL_PARTITION = "shell";
const PRELOADS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../preload");
const SHELL_PRELOAD = path.join(PRELOADS, "shell.cjs");
const APP_PRELOAD = path.join(PRELOADS, "app.cjs");
const RETURN_CHECK_MS = 5000;
const BACKGROUND = "#101114";

// The same for every window; only the app window and the servers window add a preload script.
// Spell checking is off: on some systems it fetches its dictionaries from a third party.
const SECURE = { contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, webSecurity: true, spellcheck: false };

const kinds = new WeakMap();
// a link to another site opens the system's browser at most once a second per window
const EXTERNAL_INTERVAL_MS = 1000;
const externalGates = new WeakMap();
const partitions = new Map();

let deps = null;
let creating = null;
let appWindow = null;
let appServer = null;
let serversWindow = null;
let switching = false;
// the app is quitting for real: closing a window no longer hides it
let quitting = false;
// what the app window last said it plays, and the notification area icon, made the first
// time something plays and kept until the app quits
let playback = null;
let tray = null;

function devToolsAllowed() {
    return !app.isPackaged || app.commandLine.hasSwitch("devtools");
}

// Every web contents the app ever creates passes here first.
function guard(_event, contents) {
    if (creating) kinds.set(contents, creating);

    // One that no window of the shell asked for may only be the developer tools.
    contents.on("did-start-navigation", (details) => {
        if (kinds.has(contents) || !details.isMainFrame) return;
        if (devToolsAllowed() && details.url.startsWith("devtools://")) return;
        const stray = BrowserWindow.fromWebContents(contents);
        if (stray) stray.destroy();
        else contents.close({ waitForBeforeUnload: false });
    });

    contents.on("will-navigate", (event, url) => {
        if (!mayNavigate(kinds.get(contents), url)) event.preventDefault();
    });
    contents.on("will-redirect", (event, url, _isInPlace, isMainFrame) => {
        if (isMainFrame && !mayNavigate(kinds.get(contents), url)) event.preventDefault();
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());

    // Only the app window opens anything, and never a window the page keeps a handle on.
    contents.setWindowOpenHandler(({ url }) => {
        if (kinds.get(contents) === "app") {
            const decision = openDecision(url);
            if (decision.action === "file") openFileWindow(BrowserWindow.fromWebContents(contents), decision.url);
            else if (decision.action === "external") {
                if (!externalGates.has(contents)) externalGates.set(contents, onceEvery(EXTERNAL_INTERVAL_MS));
                if (externalGates.get(contents)()) shell.openExternal(decision.url).catch(() => {});
            }
        }
        return { action: "deny" };
    });

    // The page may hold the window open (a transfer still running); the owner decides.
    contents.on("will-prevent-unload", (event) => {
        const choice = dialog.showMessageBoxSync(BrowserWindow.fromWebContents(contents), {
            type: "question",
            buttons: ["Close", "Cancel"],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
            title: "StarCore",
            message: "Transfers are running. Close anyway?",
        });
        if (choice === 0) {
            event.preventDefault();
        } else {
            switching = false;
            quitting = false;
        }
    });

    contents.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown" || !kinds.has(contents)) return;
        const key = input.key.toLowerCase();
        const modified = input.control || input.meta;
        if (key === "f5" || (modified && key === "r")) {
            event.preventDefault();
            contents.reload();
        } else if (devToolsAllowed() && (key === "f12" || (modified && input.shift && key === "i"))) {
            event.preventDefault();
            contents.toggleDevTools();
        }
    });
}

// What every partition gets once: permissions by the policy, no device access, and file
// windows that close once the download they turned into has its place on disk.
function prepare(ses) {
    const allowed = (contents, permission, details) => {
        const kind = contents ? kinds.get(contents) : undefined;
        return permission === "fileSystem" ? fileSystemAllowed(kind, details) : permissionAllowed(kind, permission);
    };
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
        callback(allowed(contents, permission, details));
    });
    ses.setPermissionCheckHandler((contents, permission, _origin, details) => Boolean(contents) && allowed(contents, permission, details));
    ses.setDevicePermissionHandler(() => false);
    ses.on("will-download", (_event, item, contents) => {
        if (!contents || kinds.get(contents) !== "file") return;
        const carrier = BrowserWindow.fromWebContents(contents);
        const settle = () => {
            if (item.getState() === "progressing" && item.getSavePath() === "") return;
            item.off("updated", settle);
            if (carrier && !carrier.isDestroyed() && contents.getURL() === "") carrier.destroy();
        };
        item.on("updated", settle);
        item.once("done", settle);
        settle();
    });
}

function create(kind, { ses, width, height, minWidth, minHeight, title, preload = null, additionalArguments = [], backgroundThrottling = true }) {
    creating = kind;
    let window;
    try {
        window = new BrowserWindow({
            width, height, minWidth, minHeight, title,
            show: false,
            backgroundColor: BACKGROUND,
            autoHideMenuBar: true,
            webPreferences: { ...SECURE, session: ses, devTools: devToolsAllowed(), additionalArguments, backgroundThrottling,
                ...(preload ? { preload } : {}) },
        });
    } finally {
        creating = null;
    }
    window.once("ready-to-show", () => window.show());
    return window;
}

function reveal(window) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
}

// An upload's progress, to the app window that sent it and to no other.
function sendProgress({ contentsId, transfer, sent, total }) {
    const contents = webContents.fromId(contentsId);
    if (!contents || contents.isDestroyed() || kinds.get(contents) !== "app") return;
    contents.send("host:transfer-progress", { id: transfer, sent, total });
}

// The server an app window shows.
export function serverOf(contents) {
    return appWindow && !appWindow.isDestroyed() && appWindow.webContents === contents ? appServer : null;
}

function updateTray() {
    if (!tray && playback && playback.state !== "none") tray = createTray({ onCommand: trayCommand });
    tray?.update(playback);
}

function trayCommand(id) {
    if (id === "open") {
        if (appWindow && !appWindow.isDestroyed()) reveal(appWindow);
        else {
            const server = activeServer(deps.store.state());
            if (server) openAppWindow(server);
            else openServersWindow();
        }
    } else if (id === "toggle" || id === "next" || id === "previous") {
        if (appWindow && !appWindow.isDestroyed()) appWindow.webContents.send("host:command", id);
    } else if (id === "servers") {
        openServersWindow();
    } else if (id === "quit") {
        quitting = true;
        app.quit();
    }
}

// A playback report the bridge accepted: only the app window's counts.
function heardPlayback(contents, report) {
    if (!appWindow || appWindow.isDestroyed() || appWindow.webContents !== contents) return;
    if (samePlayback(playback, report)) return;
    playback = report;
    updateTray();
}

export function setup({ store, shippedRoot, pagesRoot }) {
    deps = { store, shippedRoot, pagesRoot };
    serveBridge({ kindOf: (contents) => kinds.get(contents), serverOf, onPlayback: heardPlayback, showServers: () => openServersWindow() });
    app.on("before-quit", () => {
        quitting = true;
    });
    app.on("web-contents-created", guard);
    app.on("window-all-closed", () => {
        if (!switching) app.quit();
    });
    // A server may ask for a certificate of the owner's: none is ever offered on its own.
    app.on("select-client-certificate", (event, _contents, _url, _list, callback) => {
        event.preventDefault();
        callback();
    });
}

// The kind of window a web contents belongs to: "app", "file", "shell", or undefined.
export function kindOf(contents) {
    return kinds.get(contents);
}

// The window the owner means when the app is started a second time.
export function showRunning() {
    const window = [appWindow, serversWindow].find((candidate) => candidate && !candidate.isDestroyed());
    if (window) reveal(window);
}

function serverPartition(server) {
    const name = partitionFor(server.id);
    let context = partitions.get(name);
    if (!context) {
        const ses = session.fromPartition(name);
        prepare(ses);
        context = { ses, ...handleFor(ses, { server, store: deps.store, shippedRoot: deps.shippedRoot, onProgress: sendProgress }) };
        partitions.set(name, context);
    }
    return context;
}

// Shows a server's web client. One app window exists at a time: opening another server
// closes the first one's window, which abandons its requests; if the owner chooses to keep
// that window (a transfer is running), nothing changes.
export function openAppWindow(server) {
    if (appWindow && !appWindow.isDestroyed()) {
        if (appServer?.id === server.id) {
            reveal(appWindow);
            return;
        }
        const previous = appWindow;
        switching = true;
        previous.once("closed", () => {
            openAppWindow(server);
            switching = false;
        });
        previous.close();
        return;
    }

    const context = serverPartition(server);
    // its timers keep their pace while it is hidden: the audio host runs on them
    const window = create("app", { ses: context.ses, width: 1280, height: 820, minWidth: 380, minHeight: 480, title: "StarCore",
        preload: APP_PRELOAD, additionalArguments: [`--starcore-version=${app.getVersion()}`], backgroundThrottling: false });
    appWindow = window;
    appServer = server;

    // Closing while audio plays only hides the window: the music goes on, the icon stays.
    window.on("close", (event) => {
        if (quitting || switching || closeAction(playback) !== "hide") return;
        event.preventDefault();
        window.hide();
        updateTray();
    });

    // While the page shown is the shipped copy, the server is away: watch for its return.
    let checking = false;
    const watch = setInterval(async () => {
        if (checking || window.isDestroyed() || context.source.mode !== "shipped" || window.webContents.isLoading()) return;
        checking = true;
        try {
            const back = await context.probe();
            if (back && !window.isDestroyed() && context.source.mode === "shipped") window.webContents.reload();
        } finally {
            checking = false;
        }
    }, RETURN_CHECK_MS);
    window.on("closed", () => {
        clearInterval(watch);
        if (appWindow === window) {
            appWindow = null;
            appServer = null;
            playback = null;
            updateTray();
        }
    });

    window.loadURL(APP_URL).catch(() => {});
}

// A file of the server, in a window of its own: the same partition (so the relay and its
// session apply), no preload script, no handle on the app window, and no way to navigate.
export function openFileWindow(parent, url) {
    if (!parent || parent.isDestroyed()) return;
    const window = create("file", { ses: parent.webContents.session, width: 1000, height: 760, minWidth: 320, minHeight: 240, title: "StarCore" });
    window.on("page-title-updated", (event) => event.preventDefault());
    window.loadURL(url).catch(() => {});
}

export function openServersWindow() {
    if (serversWindow && !serversWindow.isDestroyed()) {
        reveal(serversWindow);
        return;
    }
    let context = partitions.get(SHELL_PARTITION);
    if (!context) {
        const ses = session.fromPartition(SHELL_PARTITION);
        prepare(ses);
        handleFor(ses, { pagesRoot: deps.pagesRoot });
        context = { ses };
        partitions.set(SHELL_PARTITION, context);
    }
    const window = create("shell", { ses: context.ses, width: 560, height: 640, minWidth: 380, minHeight: 420, title: "StarCore",
        preload: SHELL_PRELOAD });
    serversWindow = window;
    window.on("closed", () => {
        if (serversWindow === window) serversWindow = null;
    });
    window.loadURL(SERVERS_URL).catch(() => {});
}

export function closeServersWindow() {
    if (serversWindow && !serversWindow.isDestroyed()) serversWindow.close();
}

// A server leaves the list: every window of its partition closes at once, without asking
// (the owner has just said so), and what its pages kept is erased.
export function forgetServer(id) {
    const name = partitionFor(id);
    const ses = session.fromPartition(name);
    for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && window.webContents.session === ses) window.destroy();
    }
    ses.clearStorageData().catch(() => {});
    ses.clearCache().catch(() => {});
}
