// The shell's entry point: one instance, the scheme, the store, and the first window (the
// active server's web client, or the servers page when no server is known yet).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Menu, app, safeStorage } from "electron";

import { activeServer } from "../core/servers.js";
import { createStore } from "../core/store.js";
import { canEncrypt } from "./platform.js";
import { registerScheme } from "./scheme.js";
import { openAppWindow, openServersWindow, setup, showRunning } from "./windows.js";

const here = path.dirname(fileURLToPath(import.meta.url));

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

function start() {
    Menu.setApplicationMenu(null);
    const store = createStore({
        ...filesIn(app.getPath("userData")),
        encrypt: (text) => safeStorage.encryptString(text),
        decrypt: (bytes) => safeStorage.decryptString(bytes),
        canEncrypt,
    });
    setup({ store, shippedRoot: shippedRoot(), pagesRoot: path.resolve(here, "../pages") });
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
