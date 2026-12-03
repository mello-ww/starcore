// What a page can do with the system's file dialogs, end to end: the app against the stand-in
// server, each dialog answered for real by tests/e2e/dialog.ps1 (which drives the system's own
// dialog, so this run is Windows only and needs the desktop: it opens the app's window and the
// dialogs, and takes the focus while it runs). Not part of `npm run e2e`.
//
//   npx electron tests/e2e/save.mjs
//
// It works in a folder of its own inside the person's home folder (SAVE_FOLDER names another;
// it must not be one the system protects, such as the temp folder) and removes it at the end.
// What it holds the app to:
//   - the page writes the file the save dialog made, once the person chose it, and may write it
//     again while the app runs; it cannot read it, rename it or reach its folder;
//   - a file the person picked to be opened is neither read nor written this way;
//   - a folder the person picked is neither listed nor written into;
//   - a place the system protects (here the app's own data) is refused with a word from the
//     shell, and the page's next dialog still opens;
//   - the web client's own download (its queue, as Mission Control calls it) lands whole.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BrowserWindow, app, dialog, shell } from "electron";

import { startStandIn } from "./stand-in.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "starcore-desktop-save-"));
const folder = process.env.SAVE_FOLDER ? path.resolve(process.env.SAVE_FOLDER) : fs.mkdtempSync(path.join(os.homedir(), "starcore-desktop-save-"));
fs.mkdirSync(folder, { recursive: true });
app.setPath("userData", profile);

// the shell's own questions are recorded and answered "Cancel"; nothing reaches the browser
const asked = [];
dialog.showMessageBoxSync = (...args) => {
    asked.push(args.at(-1));
    return 1;
};
shell.openExternal = async () => {};

const standIn = startStandIn();
const origin = await standIn.start();
fs.writeFileSync(path.join(profile, "servers.json"), JSON.stringify({ servers: [{ id: "save-check", name: "Stand-in", origin }], active: "save-check" }));

let finished = false;
let failures = 0;
app.on("will-quit", (event) => {
    if (!finished) event.preventDefault();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function equal(actual, expected, what) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

async function check(name, run) {
    const started = Date.now();
    const took = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
    try {
        await Promise.race([run(), sleep(90000).then(() => { throw new Error("no result after 90 s"); })]);
        console.log(`ok      ${name} (${took()})`);
    } catch (error) {
        failures += 1;
        console.log(`FAILED  ${name}: ${error?.message ?? error} (${took()})`);
    }
}

function finish() {
    finished = true;
    process.on("exit", () => {
        for (const gone of [profile, ...(process.env.SAVE_FOLDER ? [] : [folder])]) {
            try {
                fs.rmSync(gone, { recursive: true, force: true });
            } catch {
                // still held by a process of the app that is closing
            }
        }
    });
    console.log(failures === 0 ? "every check ok" : `${failures} check(s) FAILED`);
    app.exit(failures === 0 ? 0 : 1);
}

setTimeout(() => {
    console.log("FAILED  the run did not finish in 8 minutes");
    failures += 1;
    finish();
}, 480000).unref();

// Starts the helper that answers this process's next file dialog with `target`.
function answerNextDialog(target) {
    return new Promise((resolve) => {
        const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "dialog.ps1"),
            "-ProcessId", String(process.pid), "-Path", target], { stdio: ["ignore", "pipe", "pipe"] });
        let said = "";
        child.stdout.on("data", (chunk) => { said += chunk; });
        child.stderr.on("data", (chunk) => { said += chunk; });
        child.on("exit", () => resolve(said.trim().split(/\r?\n/).at(-1) ?? ""));
    });
}

try {
    await import("../../src/main/main.js");
} catch (error) {
    console.log(`FAILED  the app's main could not be loaded: ${error?.message ?? error}`);
    failures += 1;
    finish();
}
app.whenReady().then(run);

async function run() {
    let win = null;
    for (let tries = 0; tries < 300 && !win; tries += 1) {
        win = BrowserWindow.getAllWindows().find((window) => !window.webContents.isLoading() && window.webContents.getURL() === "starcore://app/") ?? null;
        if (!win) await sleep(100);
    }
    if (!win) {
        console.log("FAILED  the app window did not open");
        failures += 1;
        return finish();
    }
    win.focus();
    await win.webContents.executeJavaScript("fetch('/api/auth/login', { method: 'POST', body: '{}' }).then((answer) => answer.status)", true);

    // Runs `code` in the page as if the person had just clicked, with the dialog it opens
    // answered by `target`; `code` is the body of an async function that fills `out`.
    async function withDialog(target, code) {
        const answering = answerNextDialog(target);
        const result = await win.webContents.executeJavaScript(`(async () => { const out = {};
            const attempt = async (name, run) => { try { out[name] = await run(); } catch (error) { out[name] = 'refused: ' + error.name; } };
            ${code}
            return out; })()`, true);
        equal(await answering, "answered", "the dialog's answer");
        return result;
    }
    const inPage = (code) => win.webContents.executeJavaScript(`(async () => { const out = {};
        const attempt = async (name, run) => { try { out[name] = await run(); } catch (error) { out[name] = 'refused: ' + error.name; } };
        ${code}
        return out; })()`, true);
    const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
    const WRITE = (text) => `async () => { const writable = await handle.createWritable(); await writable.write(${JSON.stringify(text)}); await writable.close(); return 'written'; }`;

    const saved = path.join(folder, "saved.txt");
    await check("1. the page writes the file the save dialog made, and cannot read it back", async () => {
        const out = await withDialog(saved, `
            const handle = await showSaveFilePicker({ suggestedName: 'saved.txt' });
            window.savedHandle = handle;
            out.name = handle.name;
            await attempt('write', ${WRITE("written by the page")});
            await attempt('read', async () => 'READ ' + await (await handle.getFile()).text());`);
        equal(out, { name: "saved.txt", write: "written", read: "refused: NotAllowedError" }, "in the page");
        equal(read(saved), "written by the page", "on disk");
    });

    await check("2. it may write that file again while the app runs, and neither rename it nor reach beside it", async () => {
        const out = await inPage(`
            const handle = window.savedHandle;
            await attempt('again', ${WRITE("written again")});
            await attempt('rename', async () => { await handle.move('renamed.cmd'); return 'RENAMED'; });
            await attempt('parent', async () => 'PARENT ' + (await handle.getParent()).name);`);
        equal([out.again, out.rename.startsWith("refused"), out.parent.startsWith("refused")], ["written", true, true], `in the page (${JSON.stringify(out)})`);
        equal([read(saved), fs.readdirSync(folder)], ["written again", ["saved.txt"]], "on disk");
    });

    await check("3. a file saved over another replaces it, once the person agreed in the system's dialog", async () => {
        const old = path.join(folder, "old.txt");
        fs.writeFileSync(old, "what the file held before");
        const out = await withDialog(old, `
            const handle = await showSaveFilePicker({ suggestedName: 'old.txt' });
            await attempt('write', ${WRITE("replaced by the page")});`);
        equal(out, { write: "written" }, "in the page");
        equal(read(old), "replaced by the page", "on disk");
        fs.rmSync(old);
    });

    await check("4. a file the person picked to be opened is neither read nor written this way", async () => {
        const picked = path.join(folder, "picked.txt");
        fs.writeFileSync(picked, "a file the person has");
        const out = await withDialog(picked, `
            const [handle] = await showOpenFilePicker();
            out.name = handle.name;
            await attempt('read', async () => 'READ ' + await (await handle.getFile()).text());
            await attempt('write', ${WRITE("overwritten by the page")});
            await attempt('remove', async () => { await handle.remove(); return 'REMOVED'; });`);
        equal(out, { name: "picked.txt", read: "refused: NotAllowedError", write: "refused: NotAllowedError", remove: "refused: NotAllowedError" }, "in the page");
        equal(read(picked), "a file the person has", "on disk");
        fs.rmSync(picked);
    });

    await check("5. a folder the person picked is neither listed nor written into", async () => {
        for (const mode of ["read", "readwrite"]) {
            const out = await withDialog(folder, `
                await attempt('picked', async () => {
                    const handle = await showDirectoryPicker({ mode: '${mode}' });
                    const names = [];
                    for await (const name of handle.keys()) names.push(name);
                    await handle.getFileHandle('planted.cmd', { create: true });
                    return 'PICKED ' + names.join(',');
                });`);
            equal(out.picked.startsWith("refused"), true, `a folder asked for with "${mode}" (${out.picked})`);
        }
        equal(fs.readdirSync(folder), ["saved.txt"], "the folder afterwards");
    });

    await check("6. a place the system protects is refused with a word from the shell, and the next dialog still opens", async () => {
        const own = path.join(profile, "planted.json");
        const before = asked.length;
        const out = await withDialog(own, `
            await attempt('save', async () => {
                const handle = await showSaveFilePicker({ suggestedName: 'planted.json' });
                await (${WRITE("{}")})();
                return 'SAVED';
            });`);
        equal(out.save.startsWith("refused"), true, `in the page (${out.save})`);
        equal([asked.length - before, asked.at(-1)?.message], [1, "StarCore cannot save here."], "the shell's word");
        equal(read(own), null, "on disk");
        const next = path.join(folder, "next.txt");
        const after = await withDialog(next, `
            const handle = await showSaveFilePicker({ suggestedName: 'next.txt' });
            await attempt('write', ${WRITE("the dialog still works")});`);
        equal([after.write, read(next)], ["written", "the dialog still works"], "the next dialog");
    });

    await check("7. the web client's own download, through its queue, lands whole where the person chose", async () => {
        const target = path.join(folder, "download.bin");
        const out = await withDialog(target, `
            const { TransferQueue, queueDownload } = await import('/ui/transfers.js');
            const queue = new TransferQueue();
            const add = queue.add.bind(queue);
            let added = null;
            queue.add = (transfer) => (added = add(transfer));
            out.queued = await queueDownload(queue, 'check', '/api/download.bin', 'download.bin', { fallback: () => { out.fallback = true; } });
            const finished = await added.finished;
            out.outcome = finished.status + (finished.error ? ': ' + finished.error : '');`);
        equal(out, { queued: true, outcome: "done" }, "in the page");
        equal(fs.statSync(target).size, 5 * 1024 * 1024, "bytes on disk");
    });

    await standIn.stop().catch(() => {});
    finish();
}
