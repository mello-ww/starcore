// The installed app, checked from outside: what the end-to-end run cannot reach, since that
// run loads the shell into an Electron of its own and the installed executable's fuses refuse
// to run anything but its own archive. Run with plain Node in desktop/:
//
//     node tests/e2e/installed.mjs "<the installed StarCore.exe>"
//
// (or name the executable in STARCORE_DESKTOP_EXE). Each check starts the app with a profile
// of its own in the temp folder and closes it. The development Electron is put through the
// same probes first, where the answer must differ, so a probe that could not fail is seen.
// Windows of the app open while it runs. Exits non-zero when a check fails.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { selfSigned } from "./certificate.mjs";
import { startStandIn } from "./stand-in.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "../..");
const devElectron = path.join(desktopDir, "node_modules", "electron", "dist", "electron.exe");
const named = process.argv[2] ?? process.env.STARCORE_DESKTOP_EXE ?? "";
const installed = named ? path.resolve(named) : "";

if (!installed || !fs.existsSync(installed)) {
    console.log('Usage: node tests/e2e/installed.mjs "<the installed StarCore.exe>"');
    process.exit(2);
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "starcore-desktop-installed-"));
// the probe NODE_OPTIONS asks for: it leaves a file behind if it ever runs
const probe = path.join(scratch, "probe.cjs");
fs.writeFileSync(probe, 'require("fs").writeFileSync(process.env.STARCORE_PROBE_MARK, String(process.pid));\n');
// within NODE_OPTIONS' quotes a backslash escapes what follows it, so the path goes with slashes
const requireProbe = `--require "${probe.replace(/\\/g, "/")}"`;

// nothing from the caller's own environment changes how the app starts
const baseEnv = { ...process.env };
delete baseEnv.ELECTRON_RUN_AS_NODE;
delete baseEnv.NODE_OPTIONS;

let failures = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, test, ms) {
    const end = Date.now() + ms;
    for (;;) {
        const value = await test();
        if (value) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await sleep(200);
    }
}

function truthy(value, what) {
    if (!value) throw new Error(what);
}

async function check(name, run) {
    const started = Date.now();
    const took = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
    try {
        await run();
        console.log(`ok      ${name} (${took()})`);
    } catch (error) {
        failures += 1;
        console.log(`FAILED  ${name}: ${error?.message ?? error} (${took()})`);
    }
}

let profiles = 0;
function profile(servers = null) {
    profiles += 1;
    const folder = path.join(scratch, `profile-${profiles}`);
    fs.mkdirSync(folder);
    if (servers) fs.writeFileSync(path.join(folder, "servers.json"), JSON.stringify(servers));
    return folder;
}

function oneServer(origin) {
    return { servers: [{ id: "installed-check", name: "Stand-in", origin }], active: "installed-check" };
}

function launch(exe, args, env = {}) {
    const child = spawn(exe, args, { env: { ...baseEnv, ...env }, stdio: "ignore" });
    const run = { pid: child.pid, code: undefined };
    child.on("exit", (code) => {
        run.code = code;
    });
    child.on("error", () => {
        run.code = -1;
    });
    run.stop = async () => {
        if (run.code === undefined) {
            try {
                execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
            } catch {
                // already gone
            }
        }
        await until("the app to close", () => run.code !== undefined, 10000).catch(() => {});
    };
    return run;
}

function powershell(script) {
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" }).trim();
}

const quoted = (text) => `'${text.replace(/'/g, "''")}'`;

// Every socket any process of this executable listens on, TCP or UDP.
function listening(exe) {
    const answer = powershell([
        `$ids = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq ${quoted(exe)} } | ForEach-Object { [int]$_.ProcessId })`,
        "$found = @()",
        '$found += @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess } | ForEach-Object { "TCP $($_.LocalAddress):$($_.LocalPort)" })',
        '$found += @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess } | ForEach-Object { "UDP $($_.LocalAddress):$($_.LocalPort)" })',
        "ConvertTo-Json -Compress -InputObject @{ processes = $ids.Count; sockets = @($found) }",
    ].join("; "));
    const value = JSON.parse(answer);
    return { processes: value.processes, sockets: [].concat(value.sockets ?? []) };
}

function windowTitle(pid) {
    return powershell(`(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).MainWindowTitle`);
}

async function freePort() {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    return port;
}

const SERVED_TITLE = "StarCore Mission Control";
const SHIPPED_TITLE = "Mission Control";

async function controls() {
    await check("control: the development Electron runs as plain Node when asked (exit 7)", async () => {
        const run = launch(devElectron, ["-e", "process.exit(7)"], { ELECTRON_RUN_AS_NODE: "1" });
        await until("its exit", () => run.code !== undefined, 15000);
        await run.stop();
        truthy(run.code === 7, `it exited with ${run.code}`);
    });

    await check("control: the development Electron obeys NODE_OPTIONS, --inspect and --remote-debugging-port", async () => {
        // an app that does nothing and stays, since the shell's own code drops the debugging switch
        const controlApp = path.join(scratch, "control-app");
        fs.mkdirSync(controlApp);
        fs.writeFileSync(path.join(controlApp, "package.json"), JSON.stringify({ name: "control", main: "main.js" }));
        fs.writeFileSync(path.join(controlApp, "main.js"), "// stays running with no window\n");
        const inspect = await freePort();
        const debugging = await freePort();
        const mark = path.join(scratch, "control-mark");
        const run = launch(devElectron, [`--inspect=127.0.0.1:${inspect}`, `--remote-debugging-port=${debugging}`, controlApp,
            `--user-data-dir=${profile()}`], { NODE_OPTIONS: requireProbe, STARCORE_PROBE_MARK: mark });
        const on = (port) => () => listening(devElectron).sockets.some((socket) => socket.endsWith(`:${port}`));
        try {
            await until("the probe's file", () => fs.existsSync(mark), 20000);
            await until(`a socket on ${inspect}`, on(inspect), 20000);
            await until(`a socket on ${debugging}`, on(debugging), 20000);
        } finally {
            await run.stop();
        }
    });

    await check("control: the development Electron obeys --ignore-certificate-errors", async () => {
        // an app that only loads the address it is given, since the shell's own code drops the switch
        const loader = path.join(scratch, "control-loader");
        fs.mkdirSync(loader);
        fs.writeFileSync(path.join(loader, "package.json"), JSON.stringify({ name: "control-loader", main: "main.js" }));
        fs.writeFileSync(path.join(loader, "main.js"), 'const { app, BrowserWindow } = require("electron");\n'
            + "app.whenReady().then(() => new BrowserWindow({ show: false }).loadURL(process.env.STARCORE_CONTROL_URL).catch(() => {}));\n");
        const standIn = startStandIn({ webClient: true, secure: selfSigned() });
        const origin = await standIn.start();
        const run = launch(devElectron, ["--ignore-certificate-errors", loader, `--user-data-dir=${profile()}`], { STARCORE_CONTROL_URL: `${origin}/` });
        try {
            await until("GET / on a server whose certificate no one knows", () => standIn.record.requests.some((request) => request.path === "/"), 20000);
        } finally {
            await run.stop();
            await standIn.stop().catch(() => {});
        }
    });
}

async function fuses() {
    await check("the installed app never runs as plain Node (ELECTRON_RUN_AS_NODE)", async () => {
        // the profile comes after the script, where plain Node would take it as the script's own argument
        const run = launch(installed, ["-e", "process.exit(7)", `--user-data-dir=${profile()}`], { ELECTRON_RUN_AS_NODE: "1" });
        await sleep(8000);
        const code = run.code;
        await run.stop();
        truthy(code !== 7, "it ran the script and exited with 7");
    });
}

async function served() {
    const standIn = startStandIn({ webClient: true });
    const origin = await standIn.start();
    const inspect = await freePort();
    const debugging = await freePort();
    const mark = path.join(scratch, "installed-mark");
    const run = launch(installed, [`--inspect=127.0.0.1:${inspect}`, `--remote-debugging-port=${debugging}`,
        `--user-data-dir=${profile(oneServer(origin))}`], { NODE_OPTIONS: requireProbe, STARCORE_PROBE_MARK: mark });
    try {
        await check("the installed app loads Mission Control from the server", async () => {
            const asked = (route) => standIn.record.requests.some((request) => request.method === "GET" && request.path === route);
            await until("GET / and GET /api/status", () => asked("/") && asked("/api/status"), 30000);
            await until(`the title "${SERVED_TITLE}"`, () => windowTitle(run.pid) === SERVED_TITLE, 15000);
        });
        await check("the installed app listens on no port, even when started with --inspect or --remote-debugging-port", async () => {
            const found = listening(installed);
            truthy(found.processes >= 2, `only ${found.processes} process(es) found`);
            truthy(found.sockets.length === 0, `it listens on ${found.sockets.join(", ")}`);
        });
        await check("the installed app ignores NODE_OPTIONS", async () => {
            truthy(!fs.existsSync(mark), "the probe NODE_OPTIONS named ran");
        });
    } finally {
        await run.stop();
        await standIn.stop().catch(() => {});
    }
}

async function shippedThenServed() {
    // the server's address is known, but nothing answers there when the app starts
    const standIn = startStandIn({ webClient: true });
    const origin = await standIn.start();
    await standIn.stop();
    const run = launch(installed, [`--user-data-dir=${profile(oneServer(origin))}`]);
    try {
        await check("with the server down, the installed app shows its shipped copy", async () => {
            await until(`the title "${SHIPPED_TITLE}"`, () => windowTitle(run.pid) === SHIPPED_TITLE, 30000);
        });
        await check("once the server answers, the installed app reloads from it", async () => {
            await standIn.start();
            await until("GET /", () => standIn.record.requests.some((request) => request.method === "GET" && request.path === "/"), 20000);
            await until(`the title "${SERVED_TITLE}"`, () => windowTitle(run.pid) === SERVED_TITLE, 15000);
        });
    } finally {
        await run.stop();
        await standIn.stop().catch(() => {});
    }
}

async function certificate() {
    const standIn = startStandIn({ webClient: true, secure: selfSigned() });
    const origin = await standIn.start();
    const run = launch(installed, ["--ignore-certificate-errors", `--user-data-dir=${profile(oneServer(origin))}`]);
    try {
        await check("the installed app refuses a certificate the system does not know, even when started with --ignore-certificate-errors", async () => {
            await until(`the title "${SHIPPED_TITLE}"`, () => windowTitle(run.pid) === SHIPPED_TITLE, 30000);
            // the shell asks the server again every five seconds while its shipped copy shows
            await sleep(7000);
            const reached = standIn.record.requests.map((request) => `${request.method} ${request.path}`);
            truthy(reached.length === 0, `the server was asked: ${reached.slice(0, 4).join(", ")}`);
            truthy(windowTitle(run.pid) === SHIPPED_TITLE, "the page was loaded from the server after all");
        });
    } finally {
        await run.stop();
        await standIn.stop().catch(() => {});
    }
}

console.log(`installed app: ${installed}`);
try {
    await controls();
    await fuses();
    await served();
    await shippedThenServed();
    await certificate();
} finally {
    await sleep(1000);
    try {
        fs.rmSync(scratch, { recursive: true, force: true });
    } catch {
        // a file a closing process still holds: the system's temp folder keeps it
    }
}
console.log(failures === 0 ? "every check ok" : `${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
