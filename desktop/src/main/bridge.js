// The shell's side of the app page's bridge. Every message is checked before anything else:
// it must come from the app page itself, in an app window, and hold what its channel expects.
// Anything else is dropped without an answer.

import { ipcMain, shell } from "electron";

import { cleanPlayback, trustedSender } from "../core/bridge-rules.js";
import { browserUrl } from "../core/window-policy.js";

// The system's browser opens at most this often for one page: a page cannot flood the desktop
// with browser tabs.
const BROWSER_INTERVAL_MS = 2000;

export function serveBridge({ kindOf, serverOf, onPlayback, showServers }) {
    const lastBrowser = new WeakMap();

    function heard(event) {
        const frame = event.senderFrame;
        if (kindOf(event.sender) !== "app") return false;
        return trustedSender({ url: frame?.url, isMainFrame: Boolean(frame) && frame === event.sender.mainFrame });
    }

    ipcMain.on("host:playback", (event, value) => {
        if (!heard(event)) return;
        const report = cleanPlayback(value);
        if (report) onPlayback(event.sender, report);
    });

    ipcMain.on("host:show-servers", (event) => {
        if (heard(event)) showServers();
    });

    ipcMain.on("host:open-in-browser", (event, route) => {
        if (!heard(event)) return;
        const server = serverOf(event.sender);
        const url = server ? browserUrl(server.origin, route) : null;
        if (!url) return;
        const now = Date.now();
        if (now - (lastBrowser.get(event.sender) ?? -Infinity) < BROWSER_INTERVAL_MS) return;
        lastBrowser.set(event.sender, now);
        shell.openExternal(url).catch(() => {});
    });
}
