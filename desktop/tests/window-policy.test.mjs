import assert from "node:assert/strict";
import { test } from "node:test";

import {
    APP_URL,
    SERVERS_URL,
    browserUrl,
    fileSystemAllowed,
    windowSize,
    mayNavigate,
    openDecision,
    permissionAllowed,
    shellSender,
} from "../src/core/window-policy.js";

test("the two addresses the shell shows", () => {
    assert.equal(APP_URL, "starcore://app/");
    assert.equal(SERVERS_URL, "starcore://shell/servers.html");
    assert.equal(mayNavigate("app", APP_URL), true);
    assert.equal(mayNavigate("shell", SERVERS_URL), true);
});

test("the app window only ever shows the app page", () => {
    assert.equal(mayNavigate("app", "starcore://app/#/satellite/x"), true);
    for (const bad of ["starcore://app/api/files/x.html", "starcore://app/other.html", "starcore://shell/servers.html",
        "https://elsewhere.test/", "file:///C:/x.html", "starcore://app/?x=1", "starcore://app/?", "starcore://app.evil/",
        "starcore://user@app/", "starcore://app:80/", "http://app/", "not a url", "", undefined]) {
        assert.equal(mayNavigate("app", bad), false, String(bad));
    }
    assert.equal(mayNavigate("shell", "starcore://shell/servers.html"), true);
    assert.equal(mayNavigate("shell", "starcore://shell/other.html"), false);
    assert.equal(mayNavigate("shell", "starcore://app/"), false);
    assert.equal(mayNavigate("file", "starcore://app/api/files/x.pdf"), false);
    assert.equal(mayNavigate("file", "starcore://app/"), false);
    assert.equal(mayNavigate("unknown", "starcore://app/"), false);
});

test("a new window is a file of the server, the system's browser, or nothing", () => {
    assert.deepEqual(openDecision("starcore://app/api/files/x.pdf"), { action: "file", url: "starcore://app/api/files/x.pdf" });
    assert.deepEqual(openDecision("https://github.com/x/y/releases"), { action: "external", url: "https://github.com/x/y/releases" });
    assert.deepEqual(openDecision("http://docs.test/a?b=1#c"), { action: "external", url: "http://docs.test/a?b=1#c" });
    for (const bad of ["starcore://app/", "starcore://shell/servers.html", "file:///C:/x", "javascript:alert(1)", "ms-settings:", "not a url",
        "starcore://app/ui/renderer.js", "starcore://shell/api/x", "https://user:pw@elsewhere.test/", "data:text/html,x",
        "https://elsewhere.test/" + "a".repeat(3000), "", null]) {
        assert.deepEqual(openDecision(bad), { action: "deny" }, String(bad).slice(0, 40));
    }
});

test("permissions are refused unless listed", () => {
    assert.equal(permissionAllowed("app", "clipboard-sanitized-write"), true);
    assert.equal(permissionAllowed("app", "fullscreen"), true);
    assert.equal(permissionAllowed("file", "fullscreen"), true);
    for (const no of ["media", "geolocation", "notifications", "openExternal", "clipboard-read", "fileSystem", "hid", "serial", "usb",
        "toString", "constructor", undefined]) {
        assert.equal(permissionAllowed("app", no), false, String(no));
    }
    assert.equal(permissionAllowed("file", "clipboard-sanitized-write"), false);
    assert.equal(permissionAllowed("shell", "fullscreen"), false);
    assert.equal(permissionAllowed("unknown", "fullscreen"), false);
});

test("the page names a route, the shell builds the address", () => {
    assert.equal(browserUrl("http://server.test:8090", "#/satellite/x"), "http://server.test:8090/#/satellite/x");
    assert.equal(browserUrl("http://server.test:8090", ""), "http://server.test:8090/");
    for (const bad of ["https://elsewhere.test", "//elsewhere.test", "#" + "a".repeat(400), "#/a b", 7,
        "#/" + "a".repeat(301), "/api/x", "#/a\nb", "#/a?b", "#/a#b", null, undefined]) {
        assert.equal(browserUrl("http://server.test:8090", bad), null, String(bad).slice(0, 40));
    }
});

test("only the servers page itself may ask the shell about servers", () => {
    assert.equal(shellSender({ url: "starcore://shell/servers.html", isMainFrame: true }), true);
    for (const sender of [
        { url: "starcore://shell/servers.html", isMainFrame: false },
        { url: "starcore://shell/other.html", isMainFrame: true },
        { url: "starcore://shell/servers.html?x=1", isMainFrame: true },
        { url: "starcore://app/", isMainFrame: true },
        { url: "https://elsewhere.test/servers.html", isMainFrame: true },
        { url: "", isMainFrame: true },
        { url: undefined, isMainFrame: true },
        {},
    ]) {
        assert.equal(shellSender(sender), false, JSON.stringify(sender));
    }
    assert.equal(shellSender(undefined), false);
});

test("each window opens at its size where the screen holds it", () => {
    const large = { width: 1920, height: 1040 };
    assert.deepEqual(windowSize("app", large), { width: 1280, height: 820, minWidth: 380, minHeight: 360 });
    assert.deepEqual(windowSize("file", large), { width: 1000, height: 760, minWidth: 320, minHeight: 240 });
    assert.deepEqual(windowSize("shell", large), { width: 560, height: 640, minWidth: 380, minHeight: 360 });
});

test("a short screen holds every window, its minimum included", () => {
    // a 1280x400 display, with and without the taskbar on it
    for (const area of [{ width: 1280, height: 400 }, { width: 1280, height: 352 }]) {
        for (const kind of ["app", "file", "shell"]) {
            const size = windowSize(kind, area);
            assert.ok(size.width <= area.width && size.height <= area.height, `${kind} in ${area.height}`);
            assert.ok(size.minWidth <= area.width && size.minHeight <= area.height, `${kind}'s minimum in ${area.height}`);
            assert.ok(size.minWidth <= size.width && size.minHeight <= size.height, `${kind}'s minimum within its size`);
        }
    }
    assert.deepEqual(windowSize("app", { width: 1280, height: 400 }), { width: 1280, height: 400, minWidth: 380, minHeight: 360 });
    assert.deepEqual(windowSize("app", { width: 1280, height: 352 }), { width: 1280, height: 352, minWidth: 380, minHeight: 352 });
});

test("an area the system did not report leaves the designed size", () => {
    for (const area of [undefined, null, {}, { width: 0, height: 0 }, { width: "x", height: NaN }]) {
        assert.deepEqual(windowSize("app", area), { width: 1280, height: 820, minWidth: 380, minHeight: 360 }, JSON.stringify(area));
    }
    assert.equal(windowSize("unknown", { width: 1280, height: 400 }), null);
});

test("the app window may write the one file the person chose in the system's dialog, nothing more", () => {
    assert.equal(fileSystemAllowed("app", { fileAccessType: "writable", isDirectory: false, filePath: "C:/x.bin" }), true);
    for (const [kind, details] of [
        ["app", { fileAccessType: "readable", isDirectory: false }],
        ["app", { fileAccessType: "writable", isDirectory: true }],
        ["app", { fileAccessType: "writable" }],
        ["app", {}],
        ["app", undefined],
        ["file", { fileAccessType: "writable", isDirectory: false }],
        ["shell", { fileAccessType: "writable", isDirectory: false }],
        [undefined, { fileAccessType: "writable", isDirectory: false }],
    ]) {
        assert.equal(fileSystemAllowed(kind, details), false, JSON.stringify([kind, details]));
    }
});
