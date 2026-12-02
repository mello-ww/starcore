// How often an upload's progress is passed to the page: at most once per interval, and once
// at the end whatever the interval, so the last word the page hears is the whole size.

export function progressGate(intervalMs, now = Date.now) {
    let last = -Infinity;
    let ended = false;
    return (sent, total) => {
        if (ended) return false;
        const at = now();
        if (sent >= total) {
            ended = true;
            last = at;
            return true;
        }
        if (at - last < intervalMs) return false;
        last = at;
        return true;
    };
}
