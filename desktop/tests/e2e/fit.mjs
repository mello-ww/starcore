// Whether the web client fits a short screen: the app's window at FIT_SIZE (content, default
// 1280x360, about what a maximised window keeps on a 1280x400 display), on a real server; below
// the window's own minimum (a browser under its toolbars, say 1280x320) the pages are drawn as
// if it were that size. It visits the sign-in form, each page of the sidebar, its first item
// and each tab inside it, then what a page opens over itself (a media grid's viewer, the
// full-screen player, a Satellite's settings, the accent picker), and fails on:
//   - a window that cannot get as small as 1280x360;
//   - a control that cannot be reached: once scrolled into view, the pointer does not find it
//     at its centre (cut off, or under something else);
//   - a picture taller than the space it is shown in, cut off, or taking more than two thirds
//     of a page (a cover, an image, a tile; a map may fill its page).
//
//   npx electron tests/e2e/fit.mjs
//
// It reads FIT_ORIGIN (the server), FIT_USERNAME and FIT_PASSWORD (a test account on it; first
// setup when it has none) and FIT_SIZE. Use an isolated Engine with some content: the pages
// show what the server holds. Starting playback plays the first "Play" the pages offer, muted.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { BrowserWindow, app } from "electron";

const origin = process.env.FIT_ORIGIN ?? "http://127.0.0.1:8097";
const username = process.env.FIT_USERNAME ?? "tester";
const password = process.env.FIT_PASSWORD ?? "a-test-password-1";
const [width, height] = (process.env.FIT_SIZE ?? "1280x360").split("x").map(Number);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// In the page: what is wrong in the given part of it (the whole page, or what covers it).
const PROBE = `window.__fit = (scopeSelector) => {
    const scope = scopeSelector === 'cover' ? cover() : document.body;
    if (!scope) return { unreachable: ['nothing covers the page: it did not open'], oversized: [], room: 0 };
    const name = (node) => (node.getAttribute('aria-label') || node.title || node.textContent || node.className || node.tagName)
        .toString().replace(/\\s+/g, ' ').trim().slice(0, 48) || node.tagName;
    const shown = (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
        && !node.closest('[hidden], [inert], [aria-hidden="true"]');
    // the person scrolls what overflows with auto or scroll; what is hidden or clipped stays where it is
    const scrolls = (node) => /(auto|scroll)/.test(getComputedStyle(node).overflowY + getComputedStyle(node).overflowX);
    const clips = (node) => node !== document.documentElement && getComputedStyle(node).overflowY !== 'visible';
    const kept = [document.documentElement, ...document.querySelectorAll('*')]
        .filter((node) => getComputedStyle(node).overflowY !== 'visible' || getComputedStyle(node).overflowX !== 'visible')
        .map((node) => [node, node.scrollTop, node.scrollLeft]);
    const bringIntoView = (node) => {
        node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        for (const [other, top, left] of kept) if (!scrolls(other)) { other.scrollTop = top; other.scrollLeft = left; }
    };
    // the part of the window a node can show, once every clipping parent has cut it
    const visibleBox = (node) => {
        let box = { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
        for (let up = node.parentElement; up; up = up.parentElement) {
            if (!clips(up)) continue;
            const r = up.getBoundingClientRect();
            box = { top: Math.max(box.top, r.top), bottom: Math.min(box.bottom, r.bottom), left: Math.max(box.left, r.left), right: Math.min(box.right, r.right) };
        }
        return box;
    };

    const unreachable = [];
    const controls = 'button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=slider], [role=switch]';
    for (const node of scope.querySelectorAll(controls)) {
        if (!shown(node) || node.disabled) continue;
        bringIntoView(node);
        const box = node.getBoundingClientRect();
        if (box.width < 1 || box.height < 1) continue;
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const seen = visibleBox(node);
        const inside = x >= seen.left && x < seen.right && y >= seen.top && y < seen.bottom;
        const hit = inside ? document.elementFromPoint(x, y) : null;
        if (!inside || !hit || !(node === hit || node.contains(hit))) {
            unreachable.push(name(node) + (inside ? ' (under ' + name(hit || document.body) + ')' : ' (cut off)'));
        }
    }

    // pictures: none taller than the space it is shown in, none cut off, and on a page none but
    // a map taking more than two thirds of it (the page's title and actions belong beside it)
    const oversized = [];
    const pictures = 'img, video, canvas, .ui-map-canvas, [class*="cover"], [class*="-art"]';
    for (const node of scope.querySelectorAll(pictures)) {
        if (!shown(node)) continue;
        if (node.parentElement && node.parentElement.closest(pictures)) continue;
        let box = node.getBoundingClientRect();
        if (box.height < 2 || box.width < 2) continue;
        // the room is what the page, or a part that scrolls up and down, shows at once (a shelf
        // that scrolls sideways is only as high as its items)
        let room = innerHeight;
        for (let up = node.parentElement; up; up = up.parentElement) {
            const vertical = up.matches('.view') || up.scrollHeight > up.clientHeight + 1;
            if (scrolls(up) && vertical && up.clientHeight > 0) room = Math.min(room, up.clientHeight);
        }
        const size = Math.round(box.height) + 'px';
        if (box.height > room + 1) { oversized.push(name(node) + ' ' + size + ' in ' + room + 'px'); continue; }
        if (scopeSelector !== 'cover' && !node.matches('.ui-map-canvas') && box.height > room * 2 / 3) { oversized.push(name(node) + ' ' + size + ', most of ' + room + 'px'); continue; }
        bringIntoView(node);
        box = node.getBoundingClientRect();
        const seen = visibleBox(node);
        if (box.top < seen.top - 2 || box.bottom > seen.bottom + 2) oversized.push(name(node) + ' ' + size + ', cut off');
    }

    for (const [node, top, left] of kept) { node.scrollTop = top; node.scrollLeft = left; }
    const view = document.querySelector('.view:not([hidden])');
    return { unreachable: [...new Set(unreachable)], oversized: [...new Set(oversized)], room: view ? view.clientHeight : 0,
        viewport: innerWidth + 'x' + innerHeight };

    // what covers most of the window, an overlay or a dialog
    function cover() {
        for (let node = document.elementFromPoint(innerWidth / 2, innerHeight / 2); node; node = node.parentElement) {
            const box = node.getBoundingClientRect();
            if (getComputedStyle(node).position === 'fixed' && box.width * box.height >= 0.6 * innerWidth * innerHeight) return node;
        }
        return null;
    }
}; true`;

const SIGN_IN = `(async () => {
    const status = await fetch('/api/auth/status').then((r) => r.json());
    if (status.authenticated) return 'signed in';
    const route = status.bootstrapped ? '/api/auth/login' : '/api/auth/setup';
    const answer = await fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ${JSON.stringify(username)}, password: ${JSON.stringify(password)} }) });
    return answer.ok ? 'signed in' : 'sign-in failed: ' + answer.status;
})()`;

const SIGNED_IN = "fetch('/api/auth/status').then((r) => r.json()).then((s) => s.authenticated)";

async function check(window) {
    const evaluate = (expression) => window.webContents.executeJavaScript(expression, true);
    const click = (selector, index = 0) => evaluate(`(() => {
        const node = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((n) => n.getClientRects().length)[${index}];
        if (!node) return null;
        node.click();
        return (node.getAttribute('aria-label') || node.textContent || '').replace(/\\s+/g, ' ').trim();
    })()`);
    const escape = async () => {
        window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
        await sleep(600);
    };
    const results = [];
    const probe = async (label, scope = "page") => {
        await evaluate(PROBE);
        const found = await evaluate(`window.__fit(${JSON.stringify(scope)})`);
        results.push({ label, ...found });
    };

    // the window gets as small as a maximised window on a 1280x400 display, whatever size the
    // pages are checked at
    window.setContentSize(1280, 360);
    await sleep(800);
    const [smallWidth, smallHeight] = window.getContentSize();
    const small = smallWidth <= 1280 && smallHeight <= 360;
    results.push({ label: "the window at 1280x360", unreachable: small ? [] : [`it stays at ${smallWidth}x${smallHeight}`], oversized: [] });

    window.setContentSize(width, height);
    await sleep(800);
    const [gotWidth, gotHeight] = window.getContentSize();
    const sized = gotWidth <= width && gotHeight <= height;
    // smaller than the window goes, the pages are drawn as if it were (again after a reload)
    const emulate = async () => {
        if (sized) return;
        window.webContents.enableDeviceEmulation({ screenPosition: "desktop", screenSize: { width, height },
            viewPosition: { x: 0, y: 0 }, viewSize: { width, height }, deviceScaleFactor: 0, scale: 1 });
        await sleep(500);
    };
    await emulate();

    if (!(await evaluate(SIGNED_IN))) await probe("sign-in", "cover");
    console.log(await evaluate(SIGN_IN));
    window.webContents.reload();
    await sleep(4000);
    await emulate();

    // a page's first media tile opens a viewer over the page, or a page of its own
    const COVERED = `(() => { for (let n = document.elementFromPoint(innerWidth / 2, innerHeight / 2); n; n = n.parentElement) {
        const b = n.getBoundingClientRect();
        if (getComputedStyle(n).position === 'fixed' && b.width * b.height >= 0.6 * innerWidth * innerHeight) return true; }
        return false; })()`;
    const firstItem = async (where) => {
        const before = await evaluate("location.hash");
        const item = await click(".view:not([hidden]) button.ui-media-tile");
        if (item === null) return;
        await sleep(1800);
        if (await evaluate(COVERED)) {
            await probe(`${where} > the viewer of ${item}`, "cover");
            await escape();
        } else if (await evaluate("location.hash") !== before) {
            await probe(`${where} > ${item}`);
            await evaluate("history.back()");
            await sleep(1500);
        }
    };

    let settingsSeen = false;
    const pages = await evaluate("document.querySelectorAll('.sidebar .nav-item').length");
    for (let page = 0; page < pages; page += 1) {
        const name = await click(".sidebar .nav-item", page);
        if (name === null) continue;
        await sleep(1800);
        await probe(`page: ${name}`);
        await firstItem(name);
        if (!settingsSeen && await evaluate("(() => { const b = document.getElementById('satellite-config-button'); return !!b && !b.hidden && b.getClientRects().length > 0; })()")) {
            await click("#satellite-config-button");
            await sleep(1000);
            await probe(`${name}'s settings`, "cover");
            await escape();
            settingsSeen = true;
        }
        const tabs = await evaluate("document.querySelectorAll('.view:not([hidden]) .ui-tab').length");
        for (let tab = 1; tab < tabs; tab += 1) {
            const tabName = await click(".view:not([hidden]) .ui-tab", tab);
            if (tabName === null) continue;
            await sleep(1500);
            await probe(`page: ${name} > ${tabName}`);
            await firstItem(`${name} > ${tabName}`);
        }
    }

    if (await click("#accent-button") !== null) {
        await sleep(600);
        await probe("the accent picker");
        await escape();
    }

    // playback: the first "Play" of a page, muted, then the full-screen player
    window.webContents.setAudioMuted(true);
    for (let page = 0; page < pages; page += 1) {
        await click(".sidebar .nav-item", page);
        await sleep(1500);
        const played = await evaluate(`(() => {
            const play = [...document.querySelectorAll('.view:not([hidden]) button')].find((b) => b.textContent.trim() === 'Play' && b.getClientRects().length);
            if (!play) return false;
            play.click();
            return true;
        })()`);
        if (played) break;
    }
    await sleep(2000);
    if (await click("[aria-label='Open the full-screen player'], [title='Open the full-screen player']") !== null) {
        await sleep(1200);
        await probe("the full-screen player", "cover");
        await escape();
    }
    await probe("a page with the player bar");
    return results;
}

function report(results) {
    let failed = 0;
    for (const { label, unreachable = [], oversized = [], room, viewport } of results) {
        const problems = [...unreachable.map((text) => `cannot reach ${text}`), ...oversized.map((text) => `picture: ${text}`)];
        failed += problems.length;
        const sizes = [viewport && `window ${viewport}`, room && `page ${room}px high`].filter(Boolean).join(", ");
        console.log(`${problems.length ? "FAIL" : "ok  "} ${label}${sizes ? ` (${sizes})` : ""}`);
        for (const problem of problems) console.log(`       ${problem}`);
    }
    console.log(failed ? `\n${failed} problem(s)` : "\nevery page fits");
    return failed;
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "starcore-fit-"));
app.setPath("userData", profile);
fs.writeFileSync(path.join(profile, "servers.json"),
    JSON.stringify({ servers: [{ id: "fit", name: "Fit", origin }], active: "fit" }));
await import("../../src/main/main.js");
app.whenReady().then(async () => {
    let code = 1;
    try {
        let window = null;
        for (let attempt = 0; attempt < 80 && !window; attempt += 1) {
            await sleep(250);
            window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().startsWith("starcore://app/")
                && !candidate.webContents.isLoading());
        }
        if (!window) throw new Error("the app window did not appear");
        await sleep(2000);
        code = report(await check(window)) ? 1 : 0;
    } catch (error) {
        console.log(`FAILED: ${error?.stack ?? error}`);
    }
    app.exit(code);
});
