/**
 * A viewer's video versions (UI contract 1.2, change 21): lighter copies of a video that its
 * provider prepares, and which one plays for what the person chose on this device and the
 * network they are on. Pure: the viewer (MediaGrid.tsx) owns the player and the control. The
 * rule is the shared fixture's, contracts/ui/fixtures/versions.json, as on the web.
 */

/** One version of the shown item, as its provider lists it. */
export interface VideoVersion {
  name: string;
  label?: unknown;
  short?: unknown;
  ready?: unknown;
}

/** One line of the control: Auto, Original, or a version. */
export interface VersionEntry {
  value: string;
  label: string;
  note: string | null;
  disabled: boolean;
  selected: boolean;
}

/** What the choice is stored under, among the Satellite's preferences on this device. */
export const VERSION_CHOICE_KEY = 'video-version';

const ORIGINAL = 'Original';
const NAMED_BY_SIZE = /^\d+p$/;

/** The item's versions that can be read as such; anything else is left out. */
export function listedVersions(versions: unknown): VideoVersion[] {
  return Array.isArray(versions)
    ? versions.filter(entry => entry && typeof entry === 'object' && typeof entry.name === 'string' && entry.name !== '')
    : [];
}

export function versionLabel(entry: VideoVersion): string {
  return entry.label === undefined || entry.label === null || entry.label === '' ? entry.name : String(entry.label);
}

// a version's short side: its own, or the digits of a name this video doesn't list ("720p")
function shortOf(name: string, entries: VideoVersion[]): number | null {
  const entry = entries.find(candidate => candidate.name === name);
  const short = entry ? Number(entry.short) : parseInt(name, 10);
  return Number.isFinite(short) ? short : null;
}

// what the stored choice stands for: "original", a version's name (one this video lists, or one
// another video would: digits and "p", whose short side is then read from the name), else "auto"
function known(choice: unknown, entries: VideoVersion[]): string {
  if (choice === 'original') {
    return 'original';
  }
  return typeof choice === 'string' && (entries.some(entry => entry.name === choice) || NAMED_BY_SIZE.test(choice))
    ? choice
    : 'auto';
}

/**
 * What plays: `play` is a version's name, or null for the original; `label` is what the
 * control reads. Auto plays the original, or the first version ready on a metered network; a
 * chosen version gives way to the nearest lighter one ready, then the original.
 */
export function pickVersion(choice: unknown, versions: unknown, metered: boolean | null): {play: string | null; label: string} {
  const entries = listedVersions(versions);
  const ready = entries.filter(entry => entry.ready === true);
  const wanted = known(choice, entries);
  if (wanted === 'original') {
    return {play: null, label: ORIGINAL};
  }
  if (wanted === 'auto') {
    const entry = metered === true ? ready[0] : undefined;
    return {play: entry ? entry.name : null, label: `Auto · ${entry ? versionLabel(entry) : ORIGINAL}`};
  }
  const exact = ready.find(entry => entry.name === wanted);
  if (exact) {
    return {play: exact.name, label: versionLabel(exact)};
  }
  const limit = shortOf(wanted, entries);
  const lighter =
    limit === null
      ? []
      : ready
          .filter(entry => Number.isFinite(Number(entry.short)) && Number(entry.short) < limit)
          .sort((a, b) => Number(b.short) - Number(a.short));
  return lighter.length ? {play: lighter[0].name, label: versionLabel(lighter[0])} : {play: null, label: ORIGINAL};
}

/**
 * What to play when a source fails, or null when nothing is left. `failed`: a version's name,
 * or null for the original. `tried`: what has already failed in this viewing (names, and
 * "original"). A version gives way to the original, the original to the first version ready.
 */
export function afterError(failed: string | null | undefined, versions: unknown, tried: unknown): string | null {
  const gone = new Set<string>(Array.isArray(tried) ? tried : []);
  if (failed !== null && failed !== undefined) {
    return gone.has('original') ? null : 'original';
  }
  const next = listedVersions(versions).find(entry => entry.ready === true && !gone.has(entry.name));
  return next ? next.name : null;
}

/** The control's entries: Auto, Original, then each version; one being prepared can't be chosen. */
export function versionEntries(choice: unknown, versions: unknown): VersionEntry[] {
  const entries = listedVersions(versions);
  const stored = choice === 'original' || entries.some(entry => entry.name === choice) ? (choice as string) : 'auto';
  return [
    {value: 'auto', label: 'Auto', note: null, disabled: false, selected: stored === 'auto'},
    {value: 'original', label: ORIGINAL, note: null, disabled: false, selected: stored === 'original'},
    ...entries.map(entry => ({
      value: entry.name,
      label: versionLabel(entry),
      note: entry.ready === true ? null : 'preparing',
      disabled: entry.ready !== true,
      selected: stored === entry.name,
    })),
  ];
}
