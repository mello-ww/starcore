// Makes the app's icon files from assets/mark.svg: the notification area icon (the mark in
// white) and the app's icon (the mark in white on black, as on Android). Run from desktop/
// with `npx electron scripts/icons.mjs` after changing the mark; the files it writes are
// committed.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BrowserWindow, app } from "electron";

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../assets");
const mark = fs.readFileSync(path.join(assets, "mark.svg"), "utf8");

// One PNG per size, drawn in a page: the mark alone, or on a black rounded square.
async function render(window, size, onBlack) {
    const dataUrl = await window.webContents.executeJavaScript(`(async () => {
        const image = new Image();
        image.src = ${JSON.stringify(`data:image/svg+xml;base64,${Buffer.from(mark).toString("base64")}`)};
        await image.decode();
        const size = ${size};
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext("2d");
        if (${onBlack}) {
            const radius = size * 0.22;
            context.fillStyle = "#000";
            context.beginPath();
            context.roundRect(0, 0, size, size, radius);
            context.fill();
            const inset = size * 0.14;
            context.drawImage(image, inset, inset, size - 2 * inset, size - 2 * inset);
        } else {
            context.drawImage(image, 0, 0, size, size);
        }
        return canvas.toDataURL("image/png");
    })()`);
    return Buffer.from(dataUrl.split(",")[1], "base64");
}

// An .ico whose entries are PNGs, which every Windows since Vista reads.
function ico(images) {
    const header = Buffer.alloc(6 + 16 * images.length);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    let offset = header.length;
    images.forEach(({ size, png }, index) => {
        const entry = 6 + 16 * index;
        header.writeUInt8(size >= 256 ? 0 : size, entry);
        header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
        header.writeUInt16LE(1, entry + 4);
        header.writeUInt16LE(32, entry + 6);
        header.writeUInt32LE(png.length, entry + 8);
        header.writeUInt32LE(offset, entry + 12);
        offset += png.length;
    });
    return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

app.whenReady().then(async () => {
    const window = new BrowserWindow({ show: false });
    await window.loadURL("data:text/html,<!doctype html><title>icons</title>");
    const tray = [];
    for (const size of [16, 20, 24, 32, 40, 48, 64]) tray.push({ size, png: await render(window, size, false) });
    const icon = [];
    for (const size of [16, 24, 32, 48, 64, 128, 256]) icon.push({ size, png: await render(window, size, true) });
    fs.writeFileSync(path.join(assets, "tray.ico"), ico(tray.filter(({ size }) => size <= 48)));
    fs.writeFileSync(path.join(assets, "tray.png"), tray.find(({ size }) => size === 32).png);
    fs.writeFileSync(path.join(assets, "tray@2x.png"), tray.find(({ size }) => size === 64).png);
    fs.writeFileSync(path.join(assets, "icon.ico"), ico(icon));
    fs.writeFileSync(path.join(assets, "icon.png"), await render(window, 512, true));
    console.log("icons written");
    app.exit(0);
});
