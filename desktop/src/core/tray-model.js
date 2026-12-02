// What the icon in the notification area shows and offers, from the last playback report
// (already cleaned by the bridge's rules), and what closing the window does.

const APP_NAME = "StarCore";
// the system's own limit for a notification area tooltip, its final NUL left out
const TOOLTIP_LIMIT = 127;

function cut(text, limit) {
    let out = "";
    for (const character of text) {
        if (out.length + character.length > limit) break;
        out += character;
    }
    return out;
}

export function trayModel(playback) {
    const state = playback?.state ?? "none";
    const active = state !== "none";
    const title = active ? (playback.title ?? "") : "";
    const artist = active ? (playback.artist ?? "") : "";
    const words = [title, artist].filter((part) => part !== "").join(" - ");
    return {
        tooltip: cut(words || APP_NAME, TOOLTIP_LIMIT),
        items: [
            { id: "open", label: "Open StarCore", enabled: true },
            { id: "toggle", label: state === "playing" ? "Pause" : "Play", enabled: active },
            { id: "next", label: "Next", enabled: active },
            { id: "previous", label: "Previous", enabled: active },
            { id: "servers", label: "Servers", enabled: true },
            { id: "quit", label: "Quit", enabled: true },
        ],
    };
}

// Closing the window while audio plays keeps the app running in the notification area;
// otherwise it ends the app.
export function closeAction(playback) {
    return playback?.state === "playing" ? "hide" : "quit";
}
