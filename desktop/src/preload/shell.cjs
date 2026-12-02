// The bridge of the shell's own servers page, and of no other page: the window it is attached
// to never shows anything else, and the shell checks the sender of every call again. Four
// calls, each a plain request with strings in and plain data out.

const { contextBridge, ipcRenderer } = require("electron");

if (window.location.origin === "starcore://shell") {
    contextBridge.exposeInMainWorld("starcoreShell", {
        list: () => ipcRenderer.invoke("shell:list"),
        add: (name, address) => ipcRenderer.invoke("shell:add", String(name), String(address)),
        remove: (id) => ipcRenderer.invoke("shell:remove", String(id)),
        open: (id) => ipcRenderer.invoke("shell:open", String(id)),
    });
}
