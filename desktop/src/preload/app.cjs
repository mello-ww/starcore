// The bridge of the app page: what Mission Control may ask of the shell, as
// window.starcoreHost. The page is the server's own code, so the bridge carries no path, no
// program and no address: plain values in, plain values out, and the shell checks every
// message again on its side. It exists only for the app page itself, at the top of its window.

const { contextBridge, ipcRenderer } = require("electron");

const VERSION_ARGUMENT = "--starcore-version=";
const TRANSFER_ID = /^[A-Za-z0-9_-]{8,64}$/;

function version() {
    const found = (process.argv || []).find((argument) => argument.startsWith(VERSION_ARGUMENT));
    return found ? found.slice(VERSION_ARGUMENT.length) : "";
}

function text(value) {
    return typeof value === "string" ? value.slice(0, 1000) : undefined;
}

const isAppPage = window.location.origin === "starcore://app" && window.location.pathname === "/"
    && window.location.search === "" && window.top === window;

if (isAppPage) {
    const progress = new Map();
    const commands = new Set();

    ipcRenderer.on("host:transfer-progress", (_event, message) => {
        const listeners = progress.get(message?.id);
        if (!listeners) return;
        const report = { sent: Number(message.sent) || 0, total: Number(message.total) || 0 };
        for (const listener of listeners) {
            try {
                listener(report);
            } catch {
                // a listener of the page's that throws stops nothing else
            }
        }
    });

    ipcRenderer.on("host:command", (_event, command) => {
        for (const listener of commands) {
            try {
                listener(String(command));
            } catch {
                // as above
            }
        }
    });

    contextBridge.exposeInMainWorld("starcoreHost", {
        kind: "desktop",
        platform: process.platform,
        version: version(),
        reportPlayback(report) {
            const value = report !== null && typeof report === "object" ? report : {};
            ipcRenderer.send("host:playback", { state: text(value.state), title: text(value.title), artist: text(value.artist) });
        },
        onPlaybackCommand(listener) {
            if (typeof listener !== "function") return () => {};
            const own = (command) => listener(command);
            commands.add(own);
            return () => commands.delete(own);
        },
        onTransferProgress(id, listener) {
            if (typeof id !== "string" || !TRANSFER_ID.test(id) || typeof listener !== "function") return () => {};
            const own = (report) => listener(report);
            if (!progress.has(id)) progress.set(id, new Set());
            progress.get(id).add(own);
            return () => {
                const listeners = progress.get(id);
                listeners?.delete(own);
                if (listeners?.size === 0) progress.delete(id);
            };
        },
        showServers() {
            ipcRenderer.send("host:show-servers");
        },
        openInBrowser(route) {
            ipcRenderer.send("host:open-in-browser", typeof route === "string" ? route.slice(0, 400) : "");
        },
    });
}
