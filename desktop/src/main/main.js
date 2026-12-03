// The shell's entry point: one instance, the scheme, the store, and the first window (the
// active server's web client, or the servers page when no server is known yet).

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Menu, app, ipcMain, safeStorage } from "electron";

import { activeServer, addServer, normalizeOrigin, removeServer, setActive } from "../core/servers.js";
import { createStore } from "../core/store.js";
import { shellSender } from "../core/window-policy.js";
import { canEncrypt } from "./platform.js";
import { registerScheme } from "./scheme.js";
import { closeServersWindow, forgetServer, kindOf, openAppWindow, openServersWindow, setup, showRunning } from "./windows.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// Chromium's remote debugging would open a port on the loopback address that drives every page
// of the app, bridge included, for whoever connects to it from any account of the machine. No
// fuse closes it, so the shell drops those switches before Chromium reads them; developer tools
// stay behind --devtools (windows.js). The switches that make Chromium accept a certificate it
// cannot verify go the same way: a certificate error has no way round it.
for (const name of ["remote-debugging-port", "remote-debugging-pipe", "ignore-certificate-errors", "ignore-certificate-errors-spki-list"]) {
    app.commandLine.removeSwitch(name);
}

// The copy of the web client shipped in the app: beside the app's files once packaged, the
// repository's own while developing.
function shippedRoot() {
    return app.isPackaged ? path.join(process.resourcesPath, "mission_control") : path.resolve(here, "../../../mission_control");
}

// The store's files live in the app's own data folder, written whole and readable by the
// signed-in user only.
function filesIn(folder) {
    return {
        read(name) {
            try {
                return fs.readFileSync(path.join(folder, name), "utf8");
            } catch {
                return null;
            }
        },
        write(name, text) {
            fs.mkdirSync(folder, { recursive: true });
            const file = path.join(folder, name);
            fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
            fs.renameSync(`${file}.tmp`, file);
        },
    };
}

const MAX_SERVERS = 20;

// What the servers page may ask. Each call checks who asks before anything else: the servers
// page itself, in the window the shell opened for it.
function serveShell(store) {
    const handle = (channel, answer) => {
        ipcMain.handle(channel, (event, ...values) => {
            const frame = event.senderFrame;
            const asked = { url: frame?.url, isMainFrame: Boolean(frame) && frame === event.sender.mainFrame };
            if (kindOf(event.sender) !== "shell" || !shellSender(asked)) throw new Error("Refused.");
            return answer(...values);
        });
    };

    handle("shell:list", () => store.state());

    // Adding asks nothing of the server: one that cannot be reached is added all the same,
    // and shows the web client's own "cannot reach" state when opened.
    handle("shell:add", (name, address) => {
        const parsed = normalizeOrigin(address);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        const state = store.state();
        if (state.servers.some((server) => server.origin === parsed.origin)) {
            return { ok: false, error: "This server is already in the list." };
        }
        if (state.servers.length >= MAX_SERVERS) return { ok: false, error: "The list is full. Remove a server first." };
        const added = addServer(state, { name, origin: parsed.origin }, randomUUID);
        // the server shown stays the one the app opens next, unless there was none
        store.save(state.active ? setActive(added, state.active) : added);
        return { ok: true, id: added.active };
    });

    handle("shell:remove", (id) => {
        const state = store.state();
        if (!state.servers.some((server) => server.id === id)) return { ok: false };
        forgetServer(id);
        store.clearToken(id);
        store.save(removeServer(state, id));
        return { ok: true };
    });

    handle("shell:open", (id) => {
        const state = setActive(store.state(), id);
        const server = activeServer(state);
        if (!server || server.id !== id) return { ok: false };
        store.save(state);
        openAppWindow(server);
        setImmediate(closeServersWindow);
        return { ok: true };
    });
}

function start() {
    Menu.setApplicationMenu(null);
    const store = createStore({
        ...filesIn(app.getPath("userData")),
        encrypt: (text) => safeStorage.encryptString(text),
        decrypt: (bytes) => safeStorage.decryptString(bytes),
        canEncrypt,
    });
    setup({ store, shippedRoot: shippedRoot(), pagesRoot: path.resolve(here, "../pages") });
    serveShell(store);
    const server = activeServer(store.state());
    if (server) openAppWindow(server);
    else openServersWindow();
}

registerScheme();

if (app.requestSingleInstanceLock()) {
    app.on("second-instance", showRunning);
    app.whenReady().then(start);
} else {
    app.quit();
}
