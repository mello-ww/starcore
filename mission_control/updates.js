// Which of this client, the server and the latest release is behind which - the same
// comparison as mobile/src/platform/updates.ts, both checked against
// contracts/updates/cases.json.
//
// Versions are compared first (semver, a pre-release before its release). With the same
// version, builds decide: the Engine and the Android app both number a build with
// `git rev-list --count HEAD`, so one counter, comparable between them (a build that is
// unknown on either side is never a difference). The latest release is compared by version
// only - GitHub does not know a release's build number.
//
// Being AHEAD (a development build) is information, never a warning.

const TAG = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+)(?:\.(\d+))?)?$/;
const RANK = { alpha: 1, beta: 2, rc: 3 };

/** A sortable [major, minor, patch, rank, number] for a version, or null. */
export function versionKey(version) {
    const match = TAG.exec(String(version ?? "").trim());
    if (!match) {
        return null;
    }
    const [, major, minor, patch, label, number] = match;
    const rank = label === undefined ? 9 : RANK[label.toLowerCase()] ?? 0;
    return [Number(major), Number(minor), Number(patch), rank, Number(number ?? 0)];
}

function compareKeys(a, b) {
    for (let index = 0; index < a.length; index += 1) {
        if (a[index] !== b[index]) {
            return a[index] < b[index] ? -1 : 1;
        }
    }
    return 0;
}

/** -1 when `a` is older than `b`, 1 when newer, 0 when equal or not comparable. */
export function compareBuilds(a, b) {
    const left = versionKey(a?.version);
    const right = versionKey(b?.version);
    if (!left || !right) {
        return 0;
    }
    const byVersion = compareKeys(left, right);
    if (byVersion !== 0) {
        return byVersion;
    }
    const x = Number.isInteger(a.build) && a.build > 0 ? a.build : null;
    const y = Number.isInteger(b.build) && b.build > 0 ? b.build : null;
    return x === null || y === null || x === y ? 0 : x < y ? -1 : 1;
}

function compareToRelease(build, latest) {
    return compareBuilds({ version: build?.version }, { version: latest?.version });
}

/**
 * `app` is this client's own build, or null when the client is served by the Engine itself
 * (Mission Control: one version with the server). `engine` is the server's build, `latest`
 * the release the Engine reported (or null). Each is { version, build }.
 *
 * Returns { behind: [{ id, text }], ahead: [text], signature }. `signature` names exactly
 * what is behind, so a dismissed notice comes back when something else becomes behind.
 */
export function assess({ app = null, engine = null, latest = null } = {}) {
    const behind = [];
    const ahead = [];
    const label = (build) => (build.build ? `${build.version}, build ${build.build}` : build.version);

    if (app && engine) {
        const order = compareBuilds(app, engine);
        if (order < 0) {
            behind.push({ id: "app-behind-server", text: `This app (${label(app)}) is behind the server (${label(engine)}).` });
        } else if (order > 0) {
            behind.push({ id: "server-behind-app", text: `The server (${label(engine)}) is behind this app (${label(app)}).` });
        }
    }
    if (latest?.version) {
        const release = `release ${latest.version}`;
        for (const [id, build, who] of [["app", app, "This app"], ["server", engine, "The server"]]) {
            if (!build) {
                continue;
            }
            const order = compareToRelease(build, latest);
            if (order < 0) {
                behind.push({ id: `${id}-behind-release`, text: `${who} (${build.version}) is behind the latest ${release}.` });
            } else if (order > 0) {
                ahead.push(`${who} (${build.version}) is ahead of the latest ${release}: a development build.`);
            }
        }
    }
    const signature = behind.map((item) => item.id).join(",")
        + (behind.length ? `|${app?.version ?? ""}.${app?.build ?? ""}|${engine?.version ?? ""}.${engine?.build ?? ""}|${latest?.version ?? ""}` : "");
    return { behind, ahead, signature };
}

/** The pages the notice and About link to: the latest release, and its APK when one was found. */
export function releaseLinks(latest) {
    const safe = (url) => (typeof url === "string" && url.startsWith("https://") ? url : null);
    return { page: safe(latest?.url), apk: safe(latest?.apk_url) };
}
