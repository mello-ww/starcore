/** Which of this app, the server and the latest release is behind which - the same
 * comparison as mission_control/updates.js, both checked against
 * contracts/updates/cases.json.
 *
 * Versions are compared first (semver, a pre-release before its release). With the same
 * version, builds decide: the Engine and this app both number a build with
 * `git rev-list --count HEAD`, so one counter, comparable between them (a build that is
 * unknown on either side is never a difference). The latest release is compared by version
 * only - GitHub does not know a release's build number.
 *
 * Being AHEAD (a development build) is information, never a warning. */

export interface BuildRef {
  version: string;
  build?: number | null;
}

/** The Engine's `/api/status` "updates": the latest release it found on GitHub. */
export interface LatestRelease {
  version: string;
  prerelease: boolean;
  url: string;
  apkUrl: string | null;
  published: string | null;
}

export interface UpdatesReport {
  enabled: boolean;
  checked: string | null;
  latest: LatestRelease | null;
}

export interface Behind {
  id: string;
  text: string;
}

export interface Assessment {
  behind: Behind[];
  ahead: string[];
  signature: string;
}

const TAG = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+)(?:\.(\d+))?)?$/;
const RANK: Record<string, number> = {alpha: 1, beta: 2, rc: 3};

export function versionKey(version: unknown): number[] | null {
  const match = TAG.exec(String(version ?? '').trim());
  if (!match) {
    return null;
  }
  const [, major, minor, patch, label, number] = match;
  const rank = label === undefined ? 9 : RANK[label.toLowerCase()] ?? 0;
  return [Number(major), Number(minor), Number(patch), rank, Number(number ?? 0)];
}

/** -1 when `a` is older than `b`, 1 when newer, 0 when equal or not comparable. */
export function compareBuilds(a: BuildRef, b: BuildRef): number {
  const left = versionKey(a.version);
  const right = versionKey(b.version);
  if (!left || !right) {
    return 0;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return left[index] < right[index] ? -1 : 1;
    }
  }
  const x = Number.isInteger(a.build) && (a.build as number) > 0 ? (a.build as number) : null;
  const y = Number.isInteger(b.build) && (b.build as number) > 0 ? (b.build as number) : null;
  return x === null || y === null || x === y ? 0 : x < y ? -1 : 1;
}

const label = (build: BuildRef) => (build.build ? `${build.version}, build ${build.build}` : build.version);

/** `app` is this app's own build, `engine` the connected server's, `latest` the release the
 * Engine reported. `signature` names exactly what is behind, so a dismissed notice comes back
 * when something else becomes behind. */
export function assess({
  app = null,
  engine = null,
  latest = null,
}: {
  app?: BuildRef | null;
  engine?: BuildRef | null;
  latest?: {version: string} | null;
}): Assessment {
  const behind: Behind[] = [];
  const ahead: string[] = [];

  if (app && engine) {
    const order = compareBuilds(app, engine);
    if (order < 0) {
      behind.push({id: 'app-behind-server', text: `This app (${label(app)}) is behind the server (${label(engine)}).`});
    } else if (order > 0) {
      behind.push({id: 'server-behind-app', text: `The server (${label(engine)}) is behind this app (${label(app)}).`});
    }
  }
  if (latest?.version) {
    const release = `release ${latest.version}`;
    const subjects: [string, BuildRef | null, string][] = [
      ['app', app, 'This app'],
      ['server', engine, 'The server'],
    ];
    for (const [id, build, who] of subjects) {
      if (!build) {
        continue;
      }
      const order = compareBuilds({version: build.version}, {version: latest.version});
      if (order < 0) {
        behind.push({id: `${id}-behind-release`, text: `${who} (${build.version}) is behind the latest ${release}.`});
      } else if (order > 0) {
        ahead.push(`${who} (${build.version}) is ahead of the latest ${release}: a development build.`);
      }
    }
  }
  const signature =
    behind.map(item => item.id).join(',') +
    (behind.length
      ? `|${app?.version ?? ''}.${app?.build ?? ''}|${engine?.version ?? ''}.${engine?.build ?? ''}|${latest?.version ?? ''}`
      : '');
  return {behind, ahead, signature};
}

function secure(url: unknown): string | null {
  return typeof url === 'string' && url.startsWith('https://') ? url : null;
}

/** Accepts `/api/status`'s "updates" as-is, or null when it is missing or malformed. */
export function parseUpdates(value: unknown): UpdatesReport | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const raw = value as Record<string, any>;
  const latest = raw.latest && typeof raw.latest === 'object' ? raw.latest : null;
  const url = secure(latest?.url);
  return {
    enabled: raw.enabled === true,
    checked: typeof raw.checked === 'string' ? raw.checked : null,
    latest:
      latest && typeof latest.version === 'string' && url
        ? {
            version: latest.version,
            prerelease: latest.prerelease === true,
            url,
            apkUrl: secure(latest.apk_url),
            published: typeof latest.published === 'string' ? latest.published : null,
          }
        : null,
  };
}
