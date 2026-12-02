// The icon in the notification area: what plays in its tooltip, and a menu that opens the app,
// controls playback, shows the servers and quits. What it shows comes from the tray model; this
// file only hands it to the system.

import path from "node:path";
import { fileURLToPath } from "node:url";

import { Menu, Tray, nativeImage } from "electron";

import { trayModel } from "../core/tray-model.js";

const ASSETS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../assets");
const ICON = path.join(ASSETS, process.platform === "win32" ? "tray.ico" : "tray.png");
// separators after these entries: opening, playback, the shell's own
const GROUP_ENDS = new Set(["open", "previous", "servers"]);

// `onCommand(id)` is called with the id of the entry chosen, or "open" for a click on the icon.
export function createTray({ onCommand }) {
    const tray = new Tray(nativeImage.createFromPath(ICON));
    tray.on("click", () => onCommand("open"));

    function update(playback) {
        const model = trayModel(playback);
        tray.setToolTip(model.tooltip);
        const template = [];
        for (const item of model.items) {
            template.push({ label: item.label, enabled: item.enabled, click: () => onCommand(item.id) });
            if (GROUP_ENDS.has(item.id)) template.push({ type: "separator" });
        }
        tray.setContextMenu(Menu.buildFromTemplate(template));
    }

    return { update, destroy: () => tray.destroy() };
}
