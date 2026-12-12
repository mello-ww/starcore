/**
 * StarCore UI contract 1.2 - this app's side of the shared rules: bindings,
 * route templates, route safety, formats and compatibility. Pure functions,
 * tested against the same fixtures (contracts/ui/) as the Engine and
 * Mission Control - see docs/reference/ui-contract.md. Nothing here ever evaluates
 * code from a document.
 */

export const CONTRACT_NAME = 'starcore.ui';
export const MAJOR = 1;
export const MINOR = 2;

export const BLOCK_TYPES = new Set([
  'heading', 'text', 'field', 'metric', 'card', 'list', 'button', 'toggle', 'slider', 'form', 'file-browser',
  // 1.1
  'chart', 'table', 'choice', 'status', 'code',
  // 1.2
  'image', 'media-list', 'media-grid', 'search', 'map', 'breadcrumb', 'actions', 'dropdown', 'openers',
]);
export const FORMATS = new Set([
  'text', 'number', 'integer', 'percent', 'bytes', 'duration',
  // 1.1
  'bitrate', 'byterate', 'date', 'time', 'datetime', 'relative',
]);
export const TONES = new Set(['neutral', 'ok', 'warn', 'danger']);
export const FORM_FIELD_KINDS = new Set([
  'text', 'number', 'select', 'toggle',
  // 1.2
  'rows',
]);
/** What a protected document's action may ask this app to prompt for (1.2, secrets.ts). */
export const SECRET_KINDS = new Set(['pin', 'recovery-key']);
/** The shared icon set - every name is a Feather glyph this app can draw. */
export const ICONS = new Set([
  'activity', 'box', 'camera', 'check', 'circle', 'clock', 'cpu', 'file', 'file-text',
  'folder', 'grid', 'hard-drive', 'home', 'image', 'info', 'layers', 'list', 'lock',
  'music', 'plus', 'settings', 'sliders', 'star', 'zap',
  // 1.2
  'chevron-left', 'chevron-right', 'download', 'edit-2', 'heart', 'map-pin', 'play', 'rotate-ccw', 'search',
  'share-2', 'trash-2', 'x',
]);
/** Device features this app offers a document beyond its blocks: the shared audio host
 * (src/media/), which the play action plays through, the media picker the pick action chooses
 * through, a window that can't be captured (every protected document has it), the
 * background backup of the phone's media (src/sync/) and the clean-up of what is backed up
 * (src/cleanup/), which the sync action opens, and its own transfers screen (src/transfers/),
 * which a document's `transfers` asks for. */
export const CLIENT_CAPABILITIES = new Set<string>([
  'device.media-cleanup', 'device.media-sync', 'device.transfers', 'media.audio', 'media.audio-gapless',
  'media.audio-offline', 'media.picker', 'secure.screen',
]);

/** Whether a document's downloads, shares and uploads go through the app's transfers screen
 * (1.2, change 19): it asks with `transfers: true`, and a protected one never does. */
export function offersTransfers(document: {transfers?: unknown; protected?: unknown} | null | undefined): boolean {
  return Boolean(document && document.transfers === true && document.protected === undefined
    && CLIENT_CAPABILITIES.has('device.transfers'));
}

/** Change 20: a natural media-grid clamps each item's ratio (width / height) to this range, and a
 * timeline holds at most this many stops (the shared vocabulary's media_grid_ratio and limit). */
export const RATIO_RANGE: [number, number] = [0.5, 2.4];
export const TIMELINE_STOPS = 600;

/** Whether this app offers every client capability a block's requires names (1.2, change 14): a
 * block it can't serve, such as a player preference its audio host doesn't apply, is left out,
 * as Developer Mode leaves out a developer block. */
export function servesBlock(block: {requires?: unknown} | null | undefined): boolean {
  const requires = block?.requires as {client?: unknown} | undefined;
  const names = requires && Array.isArray(requires.client) ? requires.client : [];
  return names.every(name => typeof name === 'string' && CLIENT_CAPABILITIES.has(name));
}
/** Satellite capabilities this app has a shared block for, and the protocol versions it speaks. */
export const CAPABILITY_VERSIONS: Record<string, number[]> = {
  'files.browse': [1], 'files.open': [1], 'audio.library': [1], 'media.gallery': [1], 'media.vault': [1],
};
/** What a files.open provider's types cover (1.2, change 16), as the shared vocabulary's file_kinds. */
export const FILE_KINDS: Record<string, string[]> = {
  image: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.heic', '.heif', '.avif', '.tif', '.tiff'],
  video: ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi'],
  audio: ['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav', '.wma', '.aif', '.aiff', '.alac'],
};
/** What a protected document (1.2) may name, and the operations its gate (src/vault/gate.ts)
 * calls. */
export const PROTECTED_CAPABILITIES: Record<string, string[]> = {'media.vault': ['status', 'unlock', 'lock', 'keep']};

const RESERVED_SEGMENTS = new Set(['assets', 'enable', 'disable', 'reload', 'ui']);
const FIRST_SEGMENT = /^[A-Za-z0-9_-]+$/;
const SEGMENT = /^[A-Za-z0-9_.~%-]+$/;
const QUERY = /^[A-Za-z0-9_.~%&=+-]*$/;
const CONTRACT_PATTERN = /^starcore\.ui\/(\d+)\.(\d+)$/;

export type Json = null | boolean | number | string | Json[] | {[key: string]: Json};

export interface UiAction {
  navigate?: string;
  params?: Record<string, Json>;
  route?: string;
  method?: 'GET' | 'POST';
  body?: Record<string, Json>;
  confirm?: string;
  then?: 'refresh' | 'back' | 'update' | {navigate: string; params?: Record<string, Json>};
  /** 1.2, protected documents only: asked in this app's own prompt, put in the body. */
  secrets?: Record<string, {kind: string; new?: boolean}>;
  /** 1.2, protected documents only: a field of the answer shown once, then dropped. */
  reveal?: string;
  /** 1.2: play through the app's audio host what the audio.library provider finds (`search`),
   * or the Satellite's own tracks: a list bound in the document (`tracks`) or what a route
   * answers (its `tracks`), from `start`, shuffled, or added to the queue (`queue`). */
  play?: {
    search?: Json;
    tracks?: Json;
    route?: string;
    start?: Json;
    shuffle?: boolean;
    queue?: 'next' | 'end';
    context?: Json;
  };
  /** 1.2 (change 10): keep the Satellite's own tracks on the phone - a list bound in the
   * document (`tracks`) or what a route answers - through the audio host's downloads. The
   * control's label and state are the app's. */
  offline?: {tracks?: Json; route?: string};
  /** 1.2: choose media through the app's picker; the route then gets the references as $value. */
  pick?: {capability: string; kinds?: string[]; multiple?: boolean; title?: Json};
  /** 1.2: open the Satellite's own native screens at a section they name ("settings"). */
  own?: string;
  /** 1.2 (change 16): show the folder holding this path, through files.browse's locate. */
  locate?: Json;
  /** 1.2: a file from one of the Satellite's own routes, saved to Downloads (download) or handed
   * to the system share sheet (share), named `name`; a download with `open` opens it in the
   * phone's own viewer instead. */
  download?: string;
  share?: string;
  open?: boolean;
  name?: Json;
  /** 1.2: run one secure operation (media.vault move_in) on the items shown or selected, behind
   * the app's own unlock prompt; `item` binds each item's id. */
  secure?: {capability: string; operation: string};
  item?: string;
  /** 1.2: pick files on the phone, each sent as the raw body of a POST to `route` with $value
   * its {name, size}; a 409 asks `conflict.confirm`, naming the file, then retries on
   * `conflict.route`. */
  upload?: {multiple?: boolean};
  /** 1.2 (upload, choose): a 409 asks `confirm`, then sends again to `route` with `body`
   * (choose falls back to the action's own route and body). */
  conflict?: {confirm?: Json; route?: string; body?: Record<string, Json>};
  /** 1.2 (change 8): pick one row of what `source` answers (`items`, each drawn by `item`, where
   * `$.` is that row) or name a new one (`create`, its route getting the text as $value); the
   * action's route then gets the chosen row as $value. */
  choose?: {
    source: string;
    items: Json;
    item: {title: Json; subtitle?: Json; image?: Json};
    title?: Json;
    empty?: Json;
    create?: {label: Json; field: Json; route: string; body?: Record<string, Json>};
  };
  /** 1.2: open the shared interface of a Satellite whose manifest says it is a section of this
   * one (section_of): its name, or a binding to it. */
  section?: Json;
  /** 1.2: open this app's own sync screen for the Satellite's own provider of `capability`
   * (src/satellites/ui/sync.ts); hidden where the app has no such screen. */
  sync?: {capability: string};
  /** 1.2 (change 9), on a route action: once it succeeded, the app reloads what it keeps from
   * that capability of the Satellite ("audio.session": the audio host's preferences and likes). */
  reloads?: string;
}

/** One block. Deliberately loose: a document is network data, so every
 * renderer checks what it reads instead of trusting a compile-time shape. */
export interface UiBlock {
  type: string;
  id?: string;
  visible?: Json;
  required?: boolean;
  developer?: boolean;
  requires?: {client?: string[]};
  [key: string]: any;
}

export interface UiSource {
  route: string;
  refresh?: number;
}

export interface UiPage {
  title?: Json;
  params?: string[];
  source?: UiSource;
  /** 1.1: more sources, bound as $sources.<name> */
  sources?: Record<string, UiSource>;
  /** 1.1: page-local values (a choice's selection), bound as $state.<key> */
  state?: Record<string, Json>;
  /** 1.1: 'stack' (the default) or 'dashboard' */
  template?: string;
  /** 1.2: this page may be kept to show while StarCore can't be reached - only the fields its
   * blocks bind, and never one named in `omit`, at any depth (satellites/ui/offline.ts) */
  offline?: boolean | {omit?: string[]};
  /** 1.2 (change 9): its sources load again when the app changes that state itself (a like in
   * the player). */
  follows?: string[];
  /** 1.2 (change 12): false when the page carries its own way out. Only Mission Control's Back
   * beside a detail page's title honours it; the app keeps its header's back and the system's. */
  back?: boolean;
  blocks: UiBlock[];
}

/** 1.2 (change 9): what the app's audio host adds to its player while it plays from the
 * document's Satellite, with the playing track as $. (media/additions.ts). */
export interface UiAudio {
  menu?: Array<{label: Json; icon?: string; visible?: Json; action: UiAction}>;
  album?: UiAction;
  artist?: UiAction;
  library?: {label: string; action: UiAction};
}

/** 1.1: a summary any client may show outside the Satellite's pages (Home).
 * Without a source, its data is the state the Satellite publishes. */
export interface UiWidget {
  id: string;
  title?: Json;
  icon?: string;
  source?: UiSource;
  blocks: UiBlock[];
  action?: UiAction;
}

export interface UiDocument {
  contract: string;
  title?: string;
  requires?: {client?: string[]; capabilities?: string[]};
  entry: string;
  navigation?: Array<{page: string; label: string; icon?: string; developer?: boolean}>;
  /** 1.2 (change 13): where the navigation sits on a wide screen. The app draws tabs whatever it says. */
  layout?: 'tabs' | 'sidebar';
  /** 1.1: a band above the navigation on top-level pages */
  header?: {source?: UiSource; blocks: UiBlock[]};
  widgets?: UiWidget[];
  pages: Record<string, UiPage>;
  /** 1.2: doesn't replace the Satellite's own screens yet (they stay the default). */
  preview?: boolean;
  /** 1.2: the Satellite's own icons, which the Engine adds to the document it serves. */
  icons?: OwnIcons;
  /** 1.2: a store the app unlocks first, through the capability its own Satellite provides;
   * `setup` is the page shown while it isn't set up (src/vault/gate.ts). */
  protected?: {capability: string; setup: string; forgot?: string};
  /** 1.2 (change 9): what the audio host adds to its player (UiAudio). */
  audio?: UiAudio;
  /** 1.2 (change 19): the app's own transfers screen, from a button in the header. */
  transfers?: boolean;
}

export interface CapabilityProvider {
  satellite: string;
  version: number;
  operations: Record<string, string>;
  enabled: boolean;
  /** A files.open provider (change 16): the kinds and extensions it opens, and its name in an
   * openers line. */
  types?: string[];
  extensions?: string[];
  label?: string;
}

export type Providers = Record<string, CapabilityProvider[]>;

export interface Scope {
  data?: any;
  page?: any;
  params?: Record<string, any>;
  value?: any;
  form?: Record<string, any>;
  state?: Record<string, any>;
  sources?: Record<string, any>;
}

export function parseContract(value: unknown): {major: number; minor: number} | null {
  const match = typeof value === 'string' ? CONTRACT_PATTERN.exec(value) : null;
  return match ? {major: Number(match[1]), minor: Number(match[2])} : null;
}

/** null when this app can render the document, else why not. */
export function checkDocument(document: any): string | null {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    return 'The interface description must be an object.';
  }
  const version = parseContract(document.contract);
  if (!version) {
    return 'The interface description has no valid contract version.';
  }
  if (version.major !== MAJOR) {
    return `This interface needs ${document.contract}; this app renders ${CONTRACT_NAME}/${MAJOR}.x. Update StarCore for Android to use it.`;
  }
  const pages = document.pages;
  if (!pages || typeof pages !== 'object' || Array.isArray(pages) || Object.keys(pages).length === 0) {
    return 'The interface description has no pages.';
  }
  if (!Object.prototype.hasOwnProperty.call(pages, document.entry)) {
    return "The interface description's entry page is missing.";
  }
  if (document.protected !== undefined) {
    // a store this app unlocks first: only one it knows how to unlock, and one that keeps
    // nothing of itself outside it
    const capability = document.protected?.capability;
    if (typeof capability !== 'string' || !Object.prototype.hasOwnProperty.call(PROTECTED_CAPABILITIES, capability)) {
      return "This interface is protected by something this app can't unlock. Update StarCore for Android to use it.";
    }
    if (document.widgets !== undefined) {
      return 'A protected interface has no widgets.';
    }
    if (Object.values(pages).some((page: any) => page && typeof page === 'object' && page.offline !== undefined)) {
      return 'A protected interface keeps nothing offline.';
    }
  }
  if (document.icons !== undefined && !knownIcons(document.icons)) {
    return "This interface ships icons this app can't draw. Update StarCore for Android to use it.";
  }
  // secrets and reveal (1.2): this app's own prompts, only for a store it unlocks, and only for
  // what it knows how to ask
  for (const action of routeActions(document)) {
    if ((action.secrets !== undefined || action.reveal !== undefined) && document.protected === undefined) {
      return "This interface asks for a secret, but isn't protected.";
    }
    if (action.secrets !== undefined && !knownSecrets(action.secrets)) {
      return "This interface asks for a secret this app doesn't know how to ask for. Update StarCore for Android to use it.";
    }
  }
  return null;
}

/** A Satellite's own icon (1.2, contract change 5), as the Engine validated it from its icons/
 * folder: a shared fallback, and path data of absolute M, L, C and Z only, which this app strokes
 * in its own colour (src/components/Glyph.tsx). The app never reads an SVG. */
export interface OwnIcon {
  fallback: string;
  stroke?: number;
  paths?: string[];
}
export type OwnIcons = Record<string, OwnIcon>;

const OWN_ICON_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const ICON_NUMBER = '-?\\d+(?:\\.\\d+)?';
const ICON_PAIR = `${ICON_NUMBER} ${ICON_NUMBER}`;
export const ICON_PATH = new RegExp(`^M${ICON_PAIR}(?:[ML]${ICON_PAIR}|C${ICON_PAIR} ${ICON_PAIR} ${ICON_PAIR}|Z)*$`);
const ICON_LIMITS = {icons: 64, paths: 32, bytes: 8192};

/** Whether a document's `icons` table is one this app can draw. */
export function knownIcons(icons: unknown): icons is OwnIcons {
  if (!icons || typeof icons !== 'object' || Array.isArray(icons)) {
    return false;
  }
  const entries = Object.entries(icons as Record<string, any>);
  if (entries.length > ICON_LIMITS.icons) {
    return false;
  }
  return entries.every(([name, entry]) => {
    if (!OWN_ICON_NAME.test(name) || ICONS.has(name) || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return false;
    }
    if (Object.keys(entry).some(key => !['fallback', 'stroke', 'paths'].includes(key)) || !ICONS.has(entry.fallback)) {
      return false;
    }
    if (entry.paths === undefined && entry.stroke === undefined) {
      return true;
    }
    return typeof entry.stroke === 'number' && entry.stroke >= 0.5 && entry.stroke <= 3
      && Array.isArray(entry.paths) && entry.paths.length > 0 && entry.paths.length <= ICON_LIMITS.paths
      && entry.paths.every((d: unknown) => typeof d === 'string' && d.length <= ICON_LIMITS.bytes && ICON_PATH.test(d));
  });
}

/** Whether `name` is an icon this app can draw: a shared one, or one of `own`. */
export function isIconName(name: unknown, own?: OwnIcons | null): name is string {
  return typeof name === 'string' && (ICONS.has(name) || Boolean(own && Object.prototype.hasOwnProperty.call(own, name)));
}

/** Whether every entry of an action's `secrets` is a kind this app asks for. */
export function knownSecrets(secrets: unknown): boolean {
  return Boolean(secrets) && typeof secrets === 'object' && !Array.isArray(secrets)
    && Object.keys(secrets as object).length > 0
    && Object.values(secrets as Record<string, any>).every(
      secret => Boolean(secret) && typeof secret === 'object' && SECRET_KINDS.has(secret.kind));
}

/** Every route action of a document that names secrets or a reveal, wherever it is. */
function routeActions(node: any, found: any[] = []): any[] {
  if (Array.isArray(node)) {
    node.forEach(item => routeActions(item, found));
  } else if (node && typeof node === 'object') {
    if (typeof node.route === 'string' && (node.secrets !== undefined || node.reveal !== undefined)) {
      found.push(node);
    }
    Object.values(node).forEach(value => routeActions(value, found));
  }
  return found;
}

/** The first enabled Satellite providing `name` in a protocol version this app speaks. */
export function findProvider(providers: Providers | null | undefined, name: string): CapabilityProvider | null {
  const versions = CAPABILITY_VERSIONS[name] ?? [];
  const candidates = providers?.[name] ?? [];
  return candidates.find(entry => entry.enabled && versions.includes(entry.version)) ?? null;
}

/** ".jpg" for "/a/b/Beach.JPG"; "" for a name without one (or a dot file). */
export function fileExtension(path: unknown): string {
  if (typeof path !== 'string') {
    return '';
  }
  const fileName = path.split(/[\\/]/).pop() ?? '';
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(dot).toLowerCase() : '';
}

/** The enabled files.open providers (1.2, change 16) that open the file at `path`: those whose
 * extensions, else their types' file_kinds, hold its extension - in the catalog's order. */
export function openersFor(providers: Providers | null | undefined, path: unknown): CapabilityProvider[] {
  const extension = fileExtension(path);
  if (!extension) {
    return [];
  }
  const versions = CAPABILITY_VERSIONS['files.open'];
  return (providers?.['files.open'] ?? []).filter(entry => {
    if (!entry || !entry.enabled || !versions.includes(entry.version) || typeof entry.operations?.open !== 'string') {
      return false;
    }
    const opens = Array.isArray(entry.extensions)
      ? entry.extensions
      : (Array.isArray(entry.types) ? entry.types : []).flatMap(kind => FILE_KINDS[kind] ?? []);
    return opens.includes(extension);
  });
}

/** The files.browse provider that can show a path's folder (the locate action, change 16). */
export function locateProvider(providers: Providers | null | undefined): CapabilityProvider | null {
  const provider = findProvider(providers, 'files.browse');
  return provider && typeof provider.operations?.locate === 'string' ? provider : null;
}

/** Whether a list's row is the one its page was opened on (`item.selected`, change 17): the
 * row is marked with the accent and the page scrolls to it. */
export function isSelectedRow(block: UiBlock | undefined, itemScope: Scope): boolean {
  return block?.item?.selected !== undefined && Boolean(resolve(block.item.selected, itemScope));
}

/** Whether a document opens another Satellite's shared interface - a section action (1.2), or
 * the openers block or locate action (change 16) - so the screen needs the list of Satellites
 * to find the one it pushes. */
export function opensOtherSatellites(document: unknown): boolean {
  return /"(section|locate)"\s*:|"type"\s*:\s*"openers"/.test(JSON.stringify(document ?? null));
}

const OPENED_PAGE = /^[a-z][a-z0-9_-]{0,47}$/;

/** What an opener or locate answered, {page, params} - null unless page is a page id and every
 * param a string (change 16): the app never opens anything else. */
export function openedPage(answer: any): {page: string; params: Record<string, string>} | null {
  if (!answer || typeof answer !== 'object' || typeof answer.page !== 'string' || !OPENED_PAGE.test(answer.page)) {
    return null;
  }
  const params = answer.params === undefined ? {} : answer.params;
  if (!params || typeof params !== 'object' || Array.isArray(params) || !Object.values(params).every(value => typeof value === 'string')) {
    return null;
  }
  return {page: answer.page, params: {...params}};
}

export function missingRequirements(
  requires: UiDocument['requires'],
  providers: Providers | null | undefined,
): Array<{kind: 'client' | 'capability'; name: string}> {
  const missing: Array<{kind: 'client' | 'capability'; name: string}> = [];
  for (const name of requires?.client ?? []) {
    if (!CLIENT_CAPABILITIES.has(name)) {
      missing.push({kind: 'client', name});
    }
  }
  for (const name of requires?.capabilities ?? []) {
    if (!findProvider(providers, name)) {
      missing.push({kind: 'capability', name});
    }
  }
  return missing;
}

function lookup(root: any, path: string[]): any {
  let value = root;
  for (const segment of path) {
    if (value === null || value === undefined || typeof value !== 'object') {
      return null;
    }
    value = Object.prototype.hasOwnProperty.call(value, segment) ? value[segment] : null;
  }
  return value === undefined ? null : value;
}

const ROOTS: Array<[string, keyof Scope]> = [
  ['$.', 'data'], ['$page.', 'page'], ['$params.', 'params'], ['$form.', 'form'], ['$state.', 'state'], ['$sources.', 'sources'],
  // 1.2: inside a value that is an object (a map's viewport: $value.bbox, $value.zoom)
  ['$value.', 'value'],
];

function resolveString(expression: string, scope: Scope): any {
  if (!expression.startsWith('$')) {
    return expression;
  }
  if (expression.startsWith('$$')) {
    return expression.slice(1);
  }
  if (expression === '$') {
    return scope.data === undefined ? null : scope.data;
  }
  if (expression === '$value') {
    return scope.value === undefined ? null : scope.value;
  }
  for (const [prefix, key] of ROOTS) {
    if (expression.startsWith(prefix)) {
      return lookup(scope[key], expression.slice(prefix.length).split('.'));
    }
  }
  return null;
}

/** A binding (or any literal, nested object or array) resolved against the
 * scope. Plain lookups only - there is no expression language. */
export function resolve(expression: any, scope: Scope): any {
  if (typeof expression === 'string') {
    return resolveString(expression, scope);
  }
  if (Array.isArray(expression)) {
    return expression.map(item => resolve(item, scope));
  }
  if (expression && typeof expression === 'object') {
    return Object.fromEntries(Object.entries(expression).map(([key, item]) => [key, resolve(item, scope)]));
  }
  return expression;
}

/** A value encoded for a route: encodeURIComponent, which leaves ! ' ( ) * as they are, with
 * those encoded too, so a name such as "photo (1).jpg" stays within the characters a route may
 * hold (isSafeRoute). */
export function encodeRouteValue(value: unknown): string {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Each {binding} placeholder is URL-encoded, so a value can never add a path segment. */
export function resolveTemplate(template: string, scope: Scope): string {
  return String(template).replace(/\{([^{}]*)\}/g, (_, expression: string) => {
    const value = resolve(expression, scope);
    return value === null || value === undefined ? '' : encodeRouteValue(value);
  });
}

// a viewer field's link (change 15): scheme and host fixed, before any binding
const HREF = /^(https?:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*(?::[0-9]{1,5})?)\/[^\s\\]*$/;

/** A viewer field's `href` as an address, or null: its bindings URL-encoded, and only when it
 * stays on the scheme and host the document wrote itself. */
export function resolveLink(template: unknown, scope: Scope): string | null {
  if (typeof template !== 'string' || template.length > 2048) {
    return null;
  }
  const start = HREF.exec(template);
  if (!start) {
    return null;
  }
  const address = resolveTemplate(template, scope);
  // an encoded binding has no '/', so the start the template wrote is the address's own
  return address.startsWith(`${start[1]}/`) && HREF.test(address) ? address : null;
}

/** Whether a resolved route stays beneath its Satellite - never a Core
 * endpoint, another Satellite or another host. */
export function isSafeRoute(route: unknown): route is string {
  if (typeof route !== 'string' || route === '') {
    return false;
  }
  const question = route.indexOf('?');
  const path = question === -1 ? route : route.slice(0, question);
  if (question !== -1 && !QUERY.test(route.slice(question + 1))) {
    return false;
  }
  const segments = path.split('/');
  if (!FIRST_SEGMENT.test(segments[0]) || RESERVED_SEGMENTS.has(segments[0])) {
    return false;
  }
  return segments.slice(1).every(segment => segment !== '' && segment !== '.' && segment !== '..' && SEGMENT.test(segment));
}

export function isVisible(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

export function toneOf(value: unknown): 'neutral' | 'ok' | 'warn' | 'danger' {
  return typeof value === 'string' && TONES.has(value) ? (value as any) : 'neutral';
}

function trimNumber(value: number, digits: number): string {
  return String(Number(value.toFixed(digits)));
}

function scaled(value: number, units: string[], base: number): string {
  let index = 0;
  let amount = value;
  while (Math.abs(amount) >= base && index < units.length - 1) {
    amount /= base;
    index += 1;
  }
  return `${index === 0 ? Math.round(amount) : trimNumber(amount, 1)} ${units[index]}`;
}

function duration(seconds: number): string {
  const total = Math.round(seconds);
  const parts: Array<[number, string]> = [[86400, 'd'], [3600, 'h'], [60, 'm'], [1, 's']];
  for (let index = 0; index < parts.length; index += 1) {
    const [size, unit] = parts[index];
    if (total >= size || size === 1) {
      const whole = Math.floor(total / size);
      const rest = index < parts.length - 1 ? Math.floor((total % size) / parts[index + 1][0]) : 0;
      return rest ? `${whole}${unit} ${rest}${parts[index + 1][1]}` : `${whole}${unit}`;
    }
  }
  return `${total}s`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
const BIT_UNITS = ['b/s', 'kb/s', 'Mb/s', 'Gb/s', 'Tb/s'];

function moment(seconds: number, format: string, utc: boolean): string {
  const date = new Date(seconds * 1000);
  const hours = utc ? date.getUTCHours() : date.getHours();
  const minutes = utc ? date.getUTCMinutes() : date.getMinutes();
  const clock = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  const day = `${utc ? date.getUTCDate() : date.getDate()} ${MONTHS[utc ? date.getUTCMonth() : date.getMonth()]} ${
    utc ? date.getUTCFullYear() : date.getFullYear()
  }`;
  return format === 'time' ? clock : format === 'date' ? day : `${day}, ${clock}`;
}

function relative(seconds: number, now: number): string {
  const difference = now - seconds;
  const size = Math.abs(difference);
  if (size < 10) {
    return 'just now';
  }
  const amount =
    size < 60
      ? `${Math.floor(size)}s`
      : size < 3600
        ? `${Math.floor(size / 60)} min`
        : size < 86400
          ? `${Math.floor(size / 3600)} h`
          : `${Math.floor(size / 86400)} d`;
  return difference > 0 ? `${amount} ago` : `in ${amount}`;
}

export interface FormatOptions {
  /** Times in UTC instead of the device's time zone - for the tests. */
  utc?: boolean;
  /** The moment `relative` measures from (epoch seconds) - for the tests. */
  now?: number;
}

/** A value as display text - see "Formats" in docs/reference/ui-contract.md. */
export function formatValue(value: unknown, format: string = 'text', unit?: string, options: FormatOptions = {}): string {
  let text: string;
  if (value === null || value === undefined) {
    return '—';
  } else if (typeof value === 'boolean') {
    text = value ? 'Yes' : 'No';
  } else if (typeof value === 'object') {
    return '—';
  } else if (typeof value !== 'number' || !Number.isFinite(value)) {
    text = String(value);
  } else if (format === 'integer') {
    text = String(Math.round(value));
  } else if (format === 'percent') {
    return `${trimNumber(value, 1)}%`;
  } else if (format === 'bytes') {
    return scaled(value, BYTE_UNITS, 1024);
  } else if (format === 'byterate') {
    return `${scaled(value, BYTE_UNITS, 1024)}/s`;
  } else if (format === 'bitrate') {
    return scaled(Math.max(value, 0) * 8, BIT_UNITS, 1000);
  } else if (format === 'duration') {
    return duration(value);
  } else if (format === 'time' || format === 'date' || format === 'datetime') {
    return moment(value, format, Boolean(options.utc));
  } else if (format === 'relative') {
    return relative(value, typeof options.now === 'number' ? options.now : Date.now() / 1000);
  } else {
    text = trimNumber(value, 2);
  }
  return unit ? `${text} ${unit}` : text;
}
