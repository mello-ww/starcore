// Frame pacing, in the desktop app and in Edge, on the same server and the same display: the
// interval between animation frames while the web client changes routes and scrolls a long
// page. The same recorder and the same scenarios run in both, as scripts inside the page.
//
// In the app:   npx electron tests/e2e/frames.mjs
// In Edge:      node tests/e2e/frames.mjs --edge   (its window must be in front: the system paints
//               nothing for a browser window behind others, and the recorder then sees no frame)
// Both read FRAMES_ORIGIN (the server), FRAMES_USERNAME and FRAMES_PASSWORD (a test account on
// it; first setup when it has none) and FRAMES_ROUTES (two routes, comma-separated, of pages
// that exist on that server; the second is the one scrolled). Use an isolated Engine.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const origin = process.env.FRAMES_ORIGIN ?? "http://127.0.0.1:8097";
const username = process.env.FRAMES_USERNAME ?? "tester";
const password = process.env.FRAMES_PASSWORD ?? "a-test-password-1";
const routes = (process.env.FRAMES_ROUTES ?? "#/satellites,#/").split(",");

// Records the intervals between animation frames until stopped; summarises them.
const RECORDER = `window.__frames = window.__frames || (() => {
    let intervals = null;
    let last = null;
    function tick(now) {
        if (!intervals) return;
        if (last !== null) intervals.push(now - last);
        last = now;
        requestAnimationFrame(tick);
    }
    return {
        start() { intervals = []; last = null; requestAnimationFrame(tick); },
        stop() {
            const list = intervals.slice().sort((a, b) => a - b);
            intervals = null;
            // no frame at all: the window is behind others or off the screen, and the system paints nothing
            if (list.length === 0) return { frames: 0, rate: 0, median: 0, p95: 0, long: 0 };
            const at = (q) => list[Math.min(list.length - 1, Math.floor(q * list.length))];
            const median = at(0.5);
            return { frames: list.length, rate: Math.round(1000 / median), median: +median.toFixed(2),
                p95: +at(0.95).toFixed(2), long: list.filter((value) => value > 2 * median).length };
        },
    };
})(); true`;

// The scenarios, each a script that resolves once done. Route changes give the page time to
// draw each one; the scroll moves the page's scrolling area a few pixels each frame.
const SCENARIOS = {
    "route changes": `(async () => {
        const wait = (ms) => new Promise((done) => setTimeout(done, ms));
        window.__frames.start();
        for (let index = 0; index < 10; index += 1) {
            location.hash = ${JSON.stringify(routes[0])};
            await wait(700);
            location.hash = ${JSON.stringify(routes[1])};
            await wait(700);
        }
        return window.__frames.stop();
    })()`,
    "ten-second scroll": `(async () => {
        location.hash = ${JSON.stringify(routes[1])};
        await new Promise((done) => setTimeout(done, 1500));
        const area = [...document.querySelectorAll('.view, main, body *')].find((node) =>
            node.offsetParent !== null && node.scrollHeight > node.clientHeight + 200 && getComputedStyle(node).overflowY === 'auto')
            || document.scrollingElement;
        let direction = 1;
        window.__frames.start();
        const started = performance.now();
        await new Promise((done) => {
            const stall = setTimeout(done, 15000);
            function step(now) {
                if (now - started > 10000) { clearTimeout(stall); return done(); }
                if (area.scrollTop + area.clientHeight >= area.scrollHeight - 2) direction = -1;
                if (area.scrollTop <= 0) direction = 1;
                area.scrollTop += 6 * direction;
                requestAnimationFrame(step);
            }
            requestAnimationFrame(step);
        });
        const result = window.__frames.stop();
        result.scrolled = area.scrollHeight - area.clientHeight;
        return result;
    })()`,
};

const SIGN_IN = `(async () => {
    const status = await fetch('/api/auth/status').then((r) => r.json());
    if (status.authenticated) return 'signed in';
    const route = status.bootstrapped ? '/api/auth/login' : '/api/auth/setup';
    const answer = await fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ${JSON.stringify(username)}, password: ${JSON.stringify(password)} }) });
    return answer.ok ? 'signed in' : 'sign-in failed: ' + answer.status;
})()`;

async function measure(evaluate, reload, label) {
    console.log(`${label}: ${await evaluate(SIGN_IN)}`);
    await reload();
    await evaluate(RECORDER);
    const rows = [];
    for (const [name, script] of Object.entries(SCENARIOS)) {
        await evaluate(RECORDER);
        rows.push({ scenario: name, ...(await evaluate(script)) });
    }
    console.log(`\n${label}`);
    console.log("| Scenario | Frames | Rate (Hz) | Median (ms) | 95th percentile (ms) | Over twice the median |");
    console.log("| --- | --- | --- | --- | --- | --- |");
    if (rows.some((row) => row.frames === 0)) console.log("(no frames: bring this window in front of the others and run again)");
    for (const row of rows) console.log(`| ${row.scenario} | ${row.frames} | ${row.rate} | ${row.median} | ${row.p95} | ${row.long} |`);
    return rows;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- in Edge, over the DevTools protocol, with a profile of its own ----------

async function inEdge() {
    const edge = process.env.FRAMES_EDGE ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "starcore-frames-edge-"));
    const port = 9333;
    const browser = spawn(edge, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--remote-allow-origins=*",
        // as the app's window, which keeps its pace when hidden: a window behind others is not slowed
        "--disable-backgrounding-occluded-windows",
        "--no-first-run", "--no-default-browser-check", "--window-size=1280,820", `${origin}/`], { stdio: "ignore" });
    try {
        let target = null;
        for (let attempt = 0; attempt < 40 && !target; attempt += 1) {
            await sleep(250);
            try {
                const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
                target = list.find((entry) => entry.type === "page" && entry.url.startsWith(origin));
            } catch {
                // not listening yet
            }
        }
        if (!target) throw new Error("Edge's page did not appear");
        const socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
        let next = 0;
        const waiting = new Map();
        socket.onmessage = (event) => {
            const message = JSON.parse(event.data);
            waiting.get(message.id)?.(message);
            waiting.delete(message.id);
        };
        const send = (method, params) => new Promise((resolve) => {
            next += 1;
            waiting.set(next, resolve);
            socket.send(JSON.stringify({ id: next, method, params }));
        });
        const evaluate = async (expression) => {
            const answer = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
            if (answer.result?.exceptionDetails) throw new Error(answer.result.exceptionDetails.text);
            return answer.result?.result?.value;
        };
        await send("Page.bringToFront", {});
        await sleep(2000);
        await measure(evaluate, async () => {
            await send("Page.reload", {});
            await sleep(4000);
        }, "Edge");
        socket.close();
    } finally {
        browser.kill();
        await sleep(1000);
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

// ---------- in the app ----------

async function inApp() {
    const { BrowserWindow, app } = await import("electron");
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "starcore-frames-app-"));
    app.setPath("userData", profile);
    fs.writeFileSync(path.join(profile, "servers.json"),
        JSON.stringify({ servers: [{ id: "frames", name: "Frames", origin }], active: "frames" }));
    await import("../../src/main/main.js");
    app.whenReady().then(async () => {
        try {
            let window = null;
            for (let attempt = 0; attempt < 80 && !window; attempt += 1) {
                await sleep(250);
                window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().startsWith("starcore://app/")
                    && !candidate.webContents.isLoading());
            }
            if (!window) throw new Error("the app window did not appear");
            window.focus();
            const evaluate = (expression) => window.webContents.executeJavaScript(expression, true);
            await sleep(2000);
            await measure(evaluate, async () => {
                window.webContents.reload();
                await sleep(4000);
            }, "The app");
        } catch (error) {
            console.log(`FAILED: ${error?.message ?? error}`);
        }
        app.exit(0);
    });
}

if (process.argv.includes("--edge")) await inEdge();
else await inApp();
