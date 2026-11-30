import React, {memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState} from 'react';
import {
  ActivityIndicator, Animated, FlatList, Image, Linking, Modal, Pressable, ScrollView, StatusBar, StyleSheet,
  Text, useWindowDimensions, View,
} from 'react-native';
import {GestureDetector, GestureHandlerRootView, type GestureType} from 'react-native-gesture-handler';
import Icon from 'react-native-vector-icons/Feather';
import {Glyph, useOwnIcons} from '../../components/Glyph';
import Video, {type VideoRef} from 'react-native-video';
import {usePinchColumnsGesture} from '../../components/pinchColumns';
import {SecureWindow} from '../../components/SecureWindow';
import {ZoomableImage} from '../../components/ZoomableImage';
import {useReducedMotion} from '../../components/motion';
import {MemoryImages, useImageSource} from './memoryImages';
import {keptPages, type GridPages} from './offline';
import {itemsAbove, pageHolding, runItems, startRun, withPageAfter, withPageBefore, type KeyOf, type Run} from './gridRun';
import {clampRatio, justifyAround} from './justified';
import {tokens, useAccent} from '../../theme';
import {formatValue, isIconName, isSafeRoute, isVisible, resolve, resolveLink, resolveTemplate, type Scope, type OwnIcons, type UiAction, type UiBlock} from './contract';
import type {BlockContext} from './UiBlocks';
import {holdPlayerAside} from '../../media/ui/dock';
import {network} from '../../media/native';
import {ChoiceSheet, RowMenuSheet} from './RowMenu';
import {afterError, listedVersions, pickVersion, VERSION_CHOICE_KEY, versionEntries, versionLabel} from './versions';
import {TimelineBar, type TimelineBarHandle} from './TimelineBar';
import {firstLoaded, readStops, stopIndex, type Stop} from './timeline';
import {useFloatingPlayerInset} from '../../components/FloatingPlayerInset';
import {rowMenu, runsHere} from './rows';

const {palette, space, type, radii} = tokens;

/**
 * The media-grid block (UI contract 1.2) and its shared viewer. A grid of images and videos
 * from the Satellite's own routes, in groups, revealed a page at a time as the screen scrolls
 * near its end; a long press starts a selection with the document's actions, and a tile opens
 * a full-screen viewer with the document's facts and actions on the item shown. Nothing here
 * knows which Satellite, or what kind of collection, it shows.
 */

/** Tiles revealed at a time: enough for a first screen, little enough to lay out at once. */
export const GRID_PAGE = 60;
/** The width a tile aims for at each size; the grid fits as many columns as that allows. */
const TILE_TARGETS: Record<string, number> = {small: 84, medium: 112, large: 168};
const GAP = 3;

type Source = {uri: string; headers?: Record<string, string>};

/** The action a tile runs: the grid's `action`, else the first `open` entry whose `visible`
 * holds and that `canRun` here (an own action needs the Satellite's own screens) - or null. */
export function tileAction(block: UiBlock, scope: Scope, canRunHere: (action: UiAction) => boolean): UiAction | null {
  if (block.action) {
    return block.action as UiAction;
  }
  for (const entry of Array.isArray((block as any).open) ? (block as any).open : []) {
    const shown = entry?.visible === undefined || isVisible(resolve(entry.visible, scope));
    if (shown && entry.action && canRunHere(entry.action)) {
      return entry.action;
    }
  }
  return null;
}

/** A tile's quick action (`quick`): the first entry whose `visible` holds and that `canRun`
 * here - a small button in the tile's corner - or null. */
export function quickAction(block: UiBlock, scope: Scope, canRunHere: (action: UiAction) => boolean): any | null {
  for (const entry of Array.isArray((block as any).quick) ? (block as any).quick : []) {
    const shown = entry?.visible === undefined || isVisible(resolve(entry.visible, scope));
    if (shown && entry.action && canRunHere(entry.action)) {
      return entry;
    }
  }
  return null;
}

/** The icon an item without an image shows (`item.icon`): a shared one, or one of the
 * document's own (`own`, UI contract 1.2) - else null. */
export function tileIcon(block: UiBlock, scope: Scope, own: OwnIcons | null = null): string | null {
  const icon = (block.item as any)?.icon;
  const name = icon !== undefined ? resolve(icon, scope) : null;
  return isIconName(name, own) ? name : null;
}

export function mediaKind(value: unknown): 'image' | 'video' {
  return value === 'video' ? 'video' : 'image';
}

/** "1:05" for a video tile's badge. */
export function clock(seconds: unknown): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** The narrowest a tile gets when the person pinches in. */
/** Where the timeline bar's stop `index` begins in the loaded run (`labels`, each item's stop):
 * its first item's index when that item is known to be loaded, else -1. `origin` is the cursor
 * the run began at (null: the page data, which opens at the first stop; undefined: unknown).
 * Mission Control's gallery.js answers the same. */
export function seekTarget(labels: unknown[], stops: Stop[], index: number, origin: string | null | undefined): number {
  const stop = stops[index];
  if (!stop) {
    return -1;
  }
  let opensAt: string | null = null;
  if (origin === null) {
    opensAt = stops.length ? stops[0].label : null;
  } else if (origin !== undefined) {
    opensAt = stops.find(entry => entry.cursor === origin)?.label ?? null;
  }
  return firstLoaded(labels, stop.label, opensAt);
}

const MIN_TILE = 48;

/** The fewest and most columns a person can pinch a grid of `width` to. */
export function columnRange(width: number): [number, number] {
  return [2, Math.min(12, Math.max(4, Math.floor((width + GAP) / (MIN_TILE + GAP))))];
}

/** Where a person's choice of a grid's size is kept (per server and Satellite, by the screen). */
export function gridPreferenceKey(block: UiBlock): string {
  return `media-grid:${typeof block.id === 'string' && block.id ? block.id : 'grid'}:columns`;
}

/** The row a scroll offset `y` falls in, from a list's [offset, length] layout. */
export function rowAt(layout: Array<[number, number]>, y: number): number {
  let low = 0;
  let high = layout.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (layout[middle][0] <= y) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return Math.max(0, low);
}

/** The first item at or after `row` (a heading row looks at the tiles below it), or -1. */
export function firstEntryFrom(rows: Row[], row: number): number {
  for (let at = row; at < rows.length; at += 1) {
    const candidate = rows[at];
    if (candidate.kind === 'tiles') {
      return candidate.entries[0].index;
    }
  }
  return -1;
}

/** The row holding item `index`, or -1. */
export function rowOfEntry(rows: Row[], index: number): number {
  return rows.findIndex(row => row.kind === 'tiles' && row.entries.some(entry => entry.index === index));
}

/** The tile width a square grid of `columns` gives at `width`: a natural grid's row height
 * (change 20), so a pinch to fewer columns makes its rows taller. */
export function rowTargetFor(width: number, columns: number): number {
  return (width - GAP * (columns - 1)) / columns;
}

/** How many columns a grid of `width` shows at `size`. */
export function gridColumns(width: number, size: string): number {
  if (size === 'full') {
    return 1;
  }
  const target = TILE_TARGETS[size] ?? TILE_TARGETS.medium;
  return Math.max(2, Math.floor((width + GAP) / (target + GAP)));
}

const asText = (value: unknown) => (present(value) ? String(value) : '');

interface Entry {
  item: any;
  key: string;
  index: number;
  scope: Scope;
  kind: 'image' | 'video';
  thumb: Source | null;
  /** width / height, for a natural grid's rows (change 20); 1 without one */
  ratio?: number;
}

/** A natural grid's tiles row (change 20) carries its height and each tile's width, in dp. */
export type Row =
  | {kind: 'group'; label: string; id: string}
  | {kind: 'tiles'; entries: Entry[]; id: string; height?: number; widths?: number[]};

/** What a grid holds: its run (gridRun, change 20) - the page data's items and the pages loaded
 * after it through `more`, or, with `more.previous`, the pages before it and a jump's run - with
 * what is on its way. Kept in a ref so a page arriving late can be dropped. */
interface Paging {
  base: any[] | null;
  collection: string | null;
  run: Run;
  loading: boolean;
  error: string | null;
  loadingPrevious: boolean;
  errorPrevious: string | null;
  jumping: boolean;
  /** the cursor of a jump that failed, for "Try again" */
  failed: string | undefined;
  /** stale-page token: every load and every jump checks it */
  token: number;
  /** pages put after the run since it began; a refresh loads `depth` of them again */
  after: number;
  depth: number;
  /** a refresh's page to load again first (the one that held the top item), until it is back */
  reload: string | undefined;
  /** the key of the item at the top of the screen */
  top: string | null;
  /** after a refresh: the keys from the top item on; the first still there is the anchor */
  follow: string[] | null;
  /** where the list puts its top after a jump or a refresh (null: the very top) */
  anchor: {key: string | null; serial: number} | null;
}

const present = (value: unknown) => value !== null && value !== undefined && value !== '';

/** A provider's cursor, from a page's scope. */
function cursorOf(template: unknown, scope: Scope): string | null {
  const value = template !== undefined ? resolve(template, scope) : null;
  return present(value) ? String(value) : null;
}

/** Nothing on its way still counts. */
function drop(state: Paging) {
  state.token += 1;
  state.loading = false;
  state.error = null;
  state.loadingPrevious = false;
  state.errorPrevious = null;
  state.jumping = false;
  state.failed = undefined;
}

/** The keys of the run from the item with `key` on (at most 200). */
function keysFrom(run: Run, key: string, keyOf: KeyOf): string[] {
  const keys = runItems(run).map((value, index) => keyOf(value, index));
  const at = keys.indexOf(key);
  return at === -1 ? [] : keys.slice(at, at + 200);
}

/** A kept grid's run again; the page data's own page is the page data. */
function keptRun(kept: GridPages, base: any[]): Run | null {
  if (!kept.pages.length) {
    return null;
  }
  const pages = kept.pages.map((items, at) => ({cursor: kept.cursors[at], items: kept.cursors[at] === null ? base : items}));
  // laid out afresh: no page counts as put above it
  return {pages, next: kept.cursor, previous: kept.previous, origin: kept.origin, start: 0};
}

/** The heights a virtualized grid lays its rows out with. */
const GROUP_HEIGHT = 40;
const TEXT_HEIGHT = 40;

export interface MediaGridModel {
  block: UiBlock;
  entries: Entry[];
  rows: Row[];
  /** [offset, length] of each row, for a FlatList's getItemLayout. */
  layout: Array<[number, number]>;
  columns: number;
  /** The width its rows are laid out at (a turn of the phone changes it). */
  width: number;
  /** Pinching the grid changes its columns (null where it can't: the picker, a `full` grid). */
  pinch: GestureType | null;
  cursor: string | null;
  loading: boolean;
  error: string | null;
  loadMore: () => void;
  /** The grid can load pages before its run (`more.previous`, change 20). */
  backward: boolean;
  /** There is a page before the run, and whether it is on its way. */
  hasPrevious: boolean;
  loadingPrevious: boolean;
  loadPrevious: () => void;
  /** A new run at a cursor (null: the page data's own). */
  jumpTo: (cursor: string | null) => void;
  /** The cursor the run began at: null at the collection's start, undefined once a page was put
   * before it that did not reach the start. */
  origin: string | null | undefined;
  /** The item at the top of the screen, so a refresh comes back to its page. */
  mark: (key: string | null) => void;
  /** Where the list puts its top after a jump or a refresh: the row of `key` (null: the top). */
  anchor: {key: string | null; serial: number} | null;
  /** The page before, on its way or failed, drawn above the rows. */
  lead: React.ReactElement | null;
  renderRow: (row: Row) => React.ReactElement;
  /** One tile at `size` wide (a shelf's, 1.2 `layout: "row"`). */
  renderTile: (entry: Entry, size: number) => React.ReactElement;
  /** A shelf's tile width: a little of the next tile shows, so the row reads as one that scrolls. */
  shelfSize: number;
  /** The select button above the grid, when the block offers a selection. */
  head: React.ReactElement | null;
  /** Loading, error and retry under the grid. */
  foot: React.ReactElement | null;
  /** The viewer, when it is open. */
  viewer: React.ReactElement | null;
  empty: string | null;
}

/**
 * Everything a media-grid is, apart from where its rows are drawn: paging through `more`
 * (stale pages dropped, a refresh reloading as many pages as were loaded), the selection
 * (kept across pages, and pruned only once everything is loaded again), the viewer, rows.
 */
export function useMediaGrid(block: UiBlock, scope: Scope, context: BlockContext, shown = Infinity): MediaGridModel {
  const {width: windowWidth} = useWindowDimensions();
  const {color: accent, onColor} = useAccent();
  const reduced = useReducedMotion();
  // the document's own icons (UI contract 1.2), which an item's icon may name
  const own = useOwnIcons();
  const item = (block.item ?? {}) as Record<string, any>;
  const formats = (item.format ?? {}) as Record<string, string>;
  // the screen's context is a new object every render: depend only on its stable functions
  const {mediaSource, runAction, setOverlay, load} = context;
  const [version, bump] = useReducer((value: number) => value + 1, 0);

  const source = useCallback(
    (template: unknown, itemScope: Scope): Source | null => {
      if (typeof template !== 'string') {
        return null;
      }
      const route = resolveTemplate(template, itemScope);
      return route && isSafeRoute(route) ? mediaSource?.(route) ?? null : null;
    },
    [mediaSource],
  );

  const imagesOf = useMemo(() => imageUrls(block, source), [block, source]);

  // ---------- paging ----------
  const more = block.more as {route?: string; cursor?: string; previous?: string} | undefined;
  // pages before the run (change 20): a grid whose provider names the page before its first
  const backward = Boolean(more?.route) && more?.previous !== undefined;
  const resolved = Array.isArray(block.items) ? block.items : resolve(block.items, scope);
  const base: any[] = Array.isArray(resolved) ? resolved : EMPTY;
  const paging = useRef<Paging>({
    base: null, collection: null, run: startRun(EMPTY, null, null, null), loading: false, error: null,
    loadingPrevious: false, errorPrevious: null, jumping: false, failed: undefined, token: 0, after: 0, depth: 0,
    reload: undefined, top: null, follow: null, anchor: null,
  });
  // an offline page (UI contract 1.2): the screen keeps this grid's loaded pages, and gives them
  // back when the page data itself came from what it kept
  const {offlineGrids} = context;
  const gridId = typeof block.id === 'string' && block.id ? block.id : 'grid';

  const keyOf = useCallback(
    (value: any, index: number) => {
      const key = item.key !== undefined ? resolve(item.key, {...scope, data: value}) : null;
      return present(key) ? String(key) : `#${index}`;
    },
    [item.key, scope.page, scope.state],
  );
  // the page data's own run: its items, and the provider's cursors after and before them
  const dataRun = useCallback(
    (items: any[]) => startRun(items, cursorOf(more?.cursor, scope), backward ? cursorOf(more?.previous, scope) : null, null),
    [more?.cursor, more?.previous, backward, scope.page, scope.state],
  );

  const pg = paging.current;
  let changedCollection = false;
  if (pg.base !== base) {
    // new page data (first load, a refresh, another filter): what the grid holds starts again
    const collection = more?.route ? resolveTemplate(more.route, {...scope, value: ''}) : null;
    const same = pg.base !== null && collection === pg.collection;
    changedCollection = !same;
    // with pages before, a refresh comes back to the page that held the item at the top
    // (without a marked item still in the run, the run's first page, as on the web)
    const marked = same && backward && pg.top !== null ? pageHolding(pg.run, pg.top, keyOf) : null;
    const holding = marked ?? (same && backward && pg.run.pages[0].cursor !== null ? pg.run.pages[0] : null);
    const from = holding ? pg.run.pages.indexOf(holding) : 0;
    const depth = same ? Math.max(0, pg.run.pages.length - 1 - from) : 0;
    pg.follow = marked ? keysFrom(pg.run, pg.top!, keyOf) : null;
    pg.base = base;
    pg.collection = collection;
    drop(pg); // any page still on its way belongs to the old data
    pg.depth = depth;
    const kept = more?.route ? offlineGrids?.restore(gridId) : null;
    const restored = kept ? keptRun(kept, base) : null;
    if (restored) {
      pg.run = restored;
      pg.reload = undefined;
      pg.after = 0;
      pg.depth = 0;
      pg.follow = null;
    } else if (holding && holding.cursor !== null) {
      // the run stays on screen until the page that held the top item is loaded again
      pg.reload = holding.cursor;
    } else {
      pg.reload = undefined;
      pg.run = dataRun(base);
      pg.after = 0;
    }
  }

  const entries: Entry[] = useMemo(
    () =>
      runItems(pg.run).map((value, index) => {
        const itemScope = {...scope, data: value};
        return {
          item: value,
          key: keyOf(value, index),
          index,
          scope: itemScope,
          kind: mediaKind(item.kind !== undefined ? resolve(item.kind, itemScope) : 'image'),
          thumb: source(item.image, itemScope),
          ratio: clampRatio(item.ratio !== undefined ? resolve(item.ratio, itemScope) : null),
        };
      }),
    [pg.run, version, scope.page, scope.state, source, keyOf],
  );
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const restoring = pg.reload !== undefined || (pg.depth > pg.after && Boolean(pg.run.next));
  if (pg.follow && !restoring && !pg.jumping) {
    // a refresh is back where it was: the item that was at the top, or the next one still there
    const known = new Set(entries.map(entry => entry.key));
    const key = pg.follow.find(candidate => known.has(candidate));
    pg.follow = null;
    if (key !== undefined) {
      pg.anchor = {key, serial: (pg.anchor?.serial ?? 0) + 1};
    }
  }

  const fetchPage = useCallback(
    (cursor: string) => {
      const route = more?.route ? resolveTemplate(more.route, {...scope, value: cursor}) : '';
      return route && isSafeRoute(route) && load ? load(route) : Promise.reject(new Error('That page points outside its Satellite.'));
    },
    [more?.route, load, scope.page, scope.state],
  );
  const itemsOf = useCallback(
    (data: any) => {
      const pageScope = {...scope, data: data ?? {}, page: data ?? {}};
      const listed = resolve(block.items, pageScope);
      return {pageScope, listed: Array.isArray(listed) ? listed : []};
    },
    [block.items, scope.page, scope.state],
  );

  const loadMore = useCallback(() => {
    const state = paging.current;
    const cursor = state.run.next;
    if (!more?.route || !cursor || state.loading || state.jumping || state.reload !== undefined || !load) {
      return;
    }
    const token = state.token;
    state.loading = true;
    state.error = null;
    state.failed = undefined;
    bump();
    fetchPage(cursor)
      .then(data => {
        if (token !== paging.current.token) {
          return; // the data changed while this page was on its way
        }
        const {pageScope, listed} = itemsOf(data);
        // a provider's cursor never repeats an item; the run keeps a broken one from doing so
        state.run = withPageAfter(state.run, cursor, listed, cursorOf(more.cursor, pageScope), keyOf);
        state.after += 1;
        state.loading = false;
        offlineGrids?.save(gridId, keptPages(state.run));
        bump();
      })
      .catch((err: any) => {
        if (token === paging.current.token) {
          state.loading = false;
          state.error = err?.message || 'The next items could not be loaded.';
          bump();
        }
      });
  }, [more?.route, more?.cursor, load, fetchPage, itemsOf, keyOf, offlineGrids, gridId]);

  // the page before the run (change 20), one at a time, put before it
  const loadPrevious = useCallback(() => {
    const state = paging.current;
    const cursor = state.run.previous;
    if (!backward || !cursor || state.loadingPrevious || state.jumping || state.reload !== undefined || !load) {
      return;
    }
    const token = state.token;
    state.loadingPrevious = true;
    state.errorPrevious = null;
    bump();
    fetchPage(cursor)
      .then(data => {
        if (token !== paging.current.token) {
          return;
        }
        const {pageScope, listed} = itemsOf(data);
        state.run = withPageBefore(state.run, cursor, listed, cursorOf(more?.previous, pageScope), keyOf);
        state.loadingPrevious = false;
        offlineGrids?.save(gridId, keptPages(state.run));
        bump();
      })
      .catch((err: any) => {
        if (token === paging.current.token) {
          state.loadingPrevious = false;
          state.errorPrevious = err?.message || 'The items before could not be loaded.';
          bump();
        }
      });
  }, [backward, more?.previous, load, fetchPage, itemsOf, keyOf, offlineGrids, gridId]);

  // a new run at a cursor (null: the page data's own); of two jumps only the last one counts
  const jumpTo = useCallback(
    (cursor: string | null) => {
      const state = paging.current;
      if (!more?.route || state.base === null) {
        return;
      }
      const depth = state.reload !== undefined && cursor === state.reload ? state.depth : 0;
      drop(state);
      state.depth = depth;
      if (cursor === null) {
        state.reload = undefined;
        state.run = dataRun(state.base);
        state.after = 0;
        state.anchor = {key: null, serial: (state.anchor?.serial ?? 0) + 1};
        offlineGrids?.save(gridId, keptPages(state.run));
        bump();
        return;
      }
      if (!load) {
        return;
      }
      const token = state.token;
      state.jumping = true;
      bump();
      fetchPage(cursor)
        .then(data => {
          if (token !== paging.current.token) {
            return;
          }
          const {pageScope, listed} = itemsOf(data);
          state.run = startRun(listed, cursorOf(more.cursor, pageScope), cursorOf(more.previous, pageScope), cursor);
          state.after = 0;
          state.jumping = false;
          if (state.reload === undefined) {
            const first = state.run.pages[0].items[0];
            const key = first === undefined ? null : keyOf(first, 0);
            state.anchor = {key, serial: (state.anchor?.serial ?? 0) + 1};
            // the item at the top until a scroll says otherwise: a scroll to where the list
            // already was sends no event
            state.top = key;
          }
          state.reload = undefined;
          offlineGrids?.save(gridId, keptPages(state.run));
          bump();
        })
        .catch((err: any) => {
          if (token === paging.current.token) {
            state.jumping = false;
            state.failed = cursor;
            state.error = err?.message || 'Those items could not be loaded.';
            bump();
          }
        });
    },
    [more?.route, more?.cursor, more?.previous, load, fetchPage, itemsOf, keyOf, dataRun, offlineGrids, gridId],
  );

  // the item at the top of the screen, so a refresh comes back to its page
  const mark = useCallback((key: string | null) => {
    paging.current.top = key;
  }, []);

  // a refresh: back to the page that held the top item, then as many pages as were loaded
  // after it, so the grid stays where it was
  useEffect(() => {
    if (pg.error || pg.jumping || pg.loading) {
      return;
    }
    if (pg.reload !== undefined) {
      jumpTo(pg.reload);
    } else if (pg.depth > pg.after && pg.run.next) {
      loadMore();
    }
  });

  const retry = useCallback(() => {
    const state = paging.current;
    if (state.failed !== undefined) {
      jumpTo(state.failed);
    } else {
      loadMore();
    }
  }, [jumpTo, loadMore]);

  // ---------- selection ----------
  const picking = context.picking;
  const pickingRef = useRef(picking);
  pickingRef.current = picking;
  const multiplePick = picking ? picking.multiple : true;
  const [selected, setSelected] = useState<Map<string, any>>(new Map());
  const [selecting, setSelecting] = useState(Boolean(picking));
  const [viewerKey, setViewerKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // another collection (a filter): the selection starts again
  useEffect(() => {
    if (changedCollection) {
      setSelected(current => (current.size ? new Map() : current));
      if (!pickingRef.current) {
        setSelecting(false);
      }
    }
  });
  // a selection keeps fresh data for what is still there, once everything loaded is loaded again;
  // with pages before (change 20) what is selected need not be on the run: it stays selected
  useEffect(() => {
    if (restoring) {
      return;
    }
    setSelected(current => {
      if (!current.size) {
        return current;
      }
      const byKey = new Map(entries.map(entry => [entry.key, entry.item]));
      const kept = backward
        ? new Map([...current].map(([key, value]) => [key, byKey.has(key) ? byKey.get(key) : value]))
        : new Map([...current.keys()].filter(key => byKey.has(key)).map(key => [key, byKey.get(key)]));
      return kept.size === current.size && [...kept].every(([key, value]) => current.get(key) === value) ? current : kept;
    });
  }, [entries, restoring, backward]);

  const toggle = useCallback(
    (key: string) => {
      setSelecting(true);
      setSelected(current => {
        const next = new Map(multiplePick ? current : []);
        if (current.has(key)) {
          next.delete(key);
        } else {
          next.set(key, entriesRef.current.find(entry => entry.key === key)?.item);
        }
        return next;
      });
    },
    [multiplePick],
  );

  // the picker hears what is chosen
  useEffect(() => {
    pickingRef.current?.onChange([...selected.values()]);
  }, [selected]);

  const clearSelection = useCallback(() => {
    setSelected(new Map());
    setSelecting(false);
  }, []);

  // every item loaded so far: what a later page brings is not selected for the person
  const selectAll = useCallback(() => {
    setSelected(new Map(entriesRef.current.map(entry => [entry.key, entry.item])));
  }, []);

  const runOnSelection = useCallback(
    async (action: UiAction) => {
      // everything selected, on whichever loaded page it is
      const chosen = [...selected.values()].map(value => ({...scope, data: value}));
      if (!chosen.length || !action) {
        return;
      }
      if (action.navigate || action.play) {
        runAction(action, chosen[0]);
        return;
      }
      if (action.secure) {
        // one request and one prompt for the whole selection (it confirms and refreshes itself)
        setBusy(true);
        const done = (await context.runSecure?.(action, chosen, imagesOf)) ?? false;
        setBusy(false);
        if (done) {
          clearSelection();
        }
        return;
      }
      const first = {...chosen[0], value: chosen.length};
      if (action.confirm && context.confirm && !(await context.confirm(asText(resolve(action.confirm, first))))) {
        return;
      }
      setBusy(true);
      const single: UiAction = {...action, confirm: undefined, then: undefined};
      let failed = 0;
      for (const itemScope of chosen) {
        if (!(await runAction(single, itemScope, undefined, {quiet: true}))) {
          failed += 1;
        }
      }
      setBusy(false);
      clearSelection();
      context.afterSelection?.(action.then, failed, chosen.length);
    },
    [selected, scope, context, runAction, clearSelection, imagesOf],
  );

  // the selection bar floats over the screen's bottom edge, above the player. It is rebuilt
  // only when the selection changes; what it runs is read from the latest render.
  // which secure actions can run changes only with the catalog: the bar is rebuilt then, never on
  // every render (the context is a new object each time, and the bar is the screen's overlay)
  const offered = (block.selection as {actions?: any[]} | undefined)?.actions;
  // an action can also depend on the page (an album only its owner may change)
  const canRunHere = (Array.isArray(offered) ? offered : [])
    .map((entry: any) =>
      canRun(context, entry?.action) && (entry?.visible === undefined || isVisible(resolve(entry.visible, scope))) ? '1' : '0',
    )
    .join('');
  const loaded = entries.length;
  const latest = useRef({scope, runOnSelection, context});
  latest.current = {scope, runOnSelection, context};
  const selection = block.selection as {actions?: any[]} | undefined;
  const selectionBar = useMemo(() => {
    const selectionActions: any[] = (Array.isArray(selection?.actions) ? selection!.actions! : []).filter((_, at) =>
      canRunHere[at] === '1',
    );
    if (!block.selection || !selecting || picking) {
      return null;
    }
    return (
      <View style={styles.selectionBar} testID="media-selection">
        <Text style={styles.selectionCount} accessibilityLiveRegion="polite">
          {selected.size ? `${selected.size} selected` : 'Select items'}
        </Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.selectionActions}>
          {selected.size < loaded && (
            <ActionPill entry={{label: 'Select all'}} scope={latest.current.scope} disabled={busy} onPress={selectAll} />
          )}
          {selectionActions.map((entry, index) => (
            <ActionPill
              key={index}
              entry={entry}
              scope={latest.current.scope}
              disabled={busy || selected.size === 0}
              onPress={() => latest.current.runOnSelection(entry.action)}
            />
          ))}
          <ActionPill entry={{label: 'Cancel'}} scope={latest.current.scope} onPress={clearSelection} />
        </ScrollView>
      </View>
    );
  }, [block.selection, selection, selecting, selected, busy, clearSelection, selectAll, picking, canRunHere, loaded]);
  useEffect(() => {
    setOverlay?.(selectionBar);
  }, [setOverlay, selectionBar]);
  useEffect(() => () => setOverlay?.(null), [setOverlay]);

  // ---------- rows ----------
  const size = typeof block.size === 'string' ? block.size : 'medium';
  const shape = typeof block.shape === 'string' ? block.shape : 'square';
  const available = Math.min(windowWidth - space.lg * 2, 1200);
  // the person's own choice of size (a pinch), remembered per server, Satellite and grid; the
  // document's `size` until they make one
  const {preferences} = context;
  const shelf = block.layout === 'row';
  const preferenceKey = picking || shelf || size === 'full' || !preferences ? null : gridPreferenceKey(block);
  const [chosen, setChosen] = useState<number | null>(() => {
    const known = preferenceKey ? preferences?.peek(preferenceKey) : null;
    return known ? Number(known) || null : null;
  });
  useEffect(() => {
    if (!preferenceKey || !preferences) {
      return;
    }
    let current = true;
    preferences
      .get(preferenceKey)
      .then(value => current && setChosen(value ? Number(value) || null : null))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [preferenceKey, preferences]);
  const [fewest, most] = columnRange(available);
  const columns = chosen ? Math.min(most, Math.max(fewest, chosen)) : gridColumns(available, size);
  const choose = useCallback(
    (next: number) => {
      setChosen(next);
      if (preferenceKey) {
        preferences?.set(preferenceKey, String(next));
      }
    },
    [preferenceKey, preferences],
  );
  const pinchGesture = usePinchColumnsGesture(columns, fewest, most, choose);
  const cell = Math.floor((available - GAP * (columns - 1)) / columns);
  const shelfSize = Math.floor((available - GAP * columns) / (columns + 0.35));
  const aspect = shape === 'wide' ? 16 / 9 : 1;
  const hasText = item.title !== undefined || item.subtitle !== undefined;
  const natural = shape === 'natural' && !shelf;

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    let label: string | undefined;
    let row: Entry[] = [];
    // a natural grid's group: justified rows at a square grid's tile width (change 20), whole
    // dp, a full row's last tile taking the remainder; nothing before the grid has a width.
    // What pages before put above the run is laid from the run's first item upward, so the rows
    // already on screen stay as they are
    const above = itemsAbove(pg.run);
    const justify = () => {
      let at = 0;
      const anchor = row.length ? Math.min(row.length, Math.max(0, above - row[0].index)) : 0;
      for (const line of justifyAround(row.map(entry => entry.ratio ?? 1), anchor, available, GAP, rowTargetFor(available, columns))) {
        const entries = row.slice(at, at + line.count);
        const widths = entries.map(entry => Math.round((entry.ratio ?? 1) * line.height));
        if (line.full) {
          widths[widths.length - 1] = Math.round(available) - GAP * (widths.length - 1) - widths.slice(0, -1).reduce((sum, width) => sum + width, 0);
        }
        out.push({kind: 'tiles', entries, id: `t-${entries[0].key}`, height: Math.round(line.height), widths});
        at += line.count;
      }
      row = [];
    };
    const flush = () => {
      if (natural) {
        justify();
      } else if (row.length) {
        out.push({kind: 'tiles', entries: row, id: `t-${row[0].key}`});
        row = [];
      }
    };
    for (const entry of shown < entries.length ? entries.slice(0, shown) : entries) {
      if (item.group !== undefined && !shelf) {
        const raw = resolve(item.group, entry.scope);
        const next = present(raw) ? formatValue(raw, formats.group) : '';
        if (next !== label) {
          flush();
          label = next;
          if (next) {
            out.push({kind: 'group', label: next, id: `g-${entry.key}`});
          }
        }
      }
      row.push(entry);
      if (row.length === columns && !natural) {
        flush();
      }
    }
    flush();
    return out;
  }, [entries, shown, columns, item.group, formats.group, shelf, natural, available, pg.run]);

  const layout = useMemo(() => {
    const tileHeight = Math.round(cell / aspect) + GAP + (hasText ? TEXT_HEIGHT : 0);
    let offset = 0;
    return rows.map(row => {
      const length =
        row.kind === 'group'
          ? GROUP_HEIGHT
          : row.height !== undefined
            ? row.height + GAP + (hasText ? TEXT_HEIGHT : 0)
            : tileHeight;
      const at: [number, number] = [offset, length];
      offset += length;
      return at;
    });
  }, [rows, cell, aspect, hasText]);

  // a tile without the viewer runs the grid's action, or the first `open` entry for its item
  const actionOf = useCallback(
    (entry: Entry) => (picking || block.viewer ? null : tileAction(block, entry.scope, action => canRun(context, action))),
    [picking, block, context],
  );
  const opens = (entry: Entry) => Boolean(picking || block.viewer || block.selection || actionOf(entry));
  const onPress = useCallback(
    (entry: Entry) => {
      const action = actionOf(entry);
      if (picking || (block.selection && selecting)) {
        toggle(entry.key);
      } else if (block.viewer) {
        setViewerKey(entry.key);
      } else if (action) {
        runAction(action, entry.scope);
      } else if (block.selection) {
        toggle(entry.key);
      }
    },
    [picking, block.selection, block.viewer, actionOf, selecting, toggle, runAction],
  );

  // a tile's menu (1.2): a long press, where it doesn't select; only what this app can run
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const canMenu = Boolean(block.menu) && !picking && !block.selection;
  const openMenu = useCallback(
    (key: string) => {
      const entry = entriesRef.current.find(candidate => candidate.key === key);
      if (entry && rowMenu(block, entry.scope, action => runsHere(action, latest.current.context)).length) {
        setMenuKey(key);
      }
    },
    [block],
  );
  const menuEntry = menuKey !== null ? entries.find(entry => entry.key === menuKey) ?? null : null;
  const menuSheet = menuEntry ? (
    <RowMenuSheet
      title={item.title !== undefined ? asText(resolve(item.title, menuEntry.scope)) : ''}
      entries={rowMenu(block, menuEntry.scope, action => runsHere(action, context))}
      scope={menuEntry.scope}
      onRun={entry => runAction(entry.action, menuEntry.scope, undefined, {update: bump})}
      onClose={() => setMenuKey(null)}
    />
  ) : null;
  // a quick action's answer merged into its item (`then: "update"`) redraws the tiles
  const runQuick = useCallback(
    (action: UiAction, itemScope: Scope) => runAction(action, itemScope, undefined, {update: bump}),
    [runAction],
  );

  // `height`: a natural row's (change 20), the tile then drawn `tileSize` wide at that height
  const renderTile = (entry: Entry, tileSize: number, height?: number) => (
    <Tile
      key={entry.key}
      entry={entry}
      size={tileSize}
      textHeight={hasText ? TEXT_HEIGHT : 0}
      aspect={height ? tileSize / height : aspect}
      round={shape === 'round'}
      title={item.title !== undefined ? asText(resolve(item.title, entry.scope)) : ''}
      subtitle={item.subtitle !== undefined ? resolve(item.subtitle, entry.scope) : null}
      subtitleFormat={formats.subtitle}
      duration={item.duration !== undefined ? resolve(item.duration, entry.scope) : null}
      selectable={Boolean(block.selection || picking)}
      selecting={selecting}
      selected={selected.has(entry.key)}
      accent={accent}
      onAccent={onColor}
      reduced={reduced}
      icon={tileIcon(block, entry.scope, own)}
      quick={picking || selecting ? null : quickAction(block, entry.scope, action => canRun(context, action))}
      onQuick={runQuick}
      onPress={opens(entry) ? onPress : undefined}
      onLongPress={block.selection || picking ? toggle : canMenu ? openMenu : undefined}
    />
  );

  const renderRow = (row: Row) =>
    row.kind === 'group' ? (
      <Text key={row.id} style={styles.group} accessibilityRole="header" numberOfLines={1}>
        {row.label}
      </Text>
    ) : (
      <View key={row.id} style={styles.row}>
        {row.entries.map((entry, at) => (row.widths ? renderTile(entry, row.widths[at], row.height) : renderTile(entry, cell)))}
      </View>
    );

  const head =
    block.selection && !selecting ? (
      <Pressable
        onPress={() => setSelecting(true)}
        accessibilityRole="button"
        style={({pressed}) => [styles.selectButton, pressed && styles.pressed]}>
        <Text style={styles.pillLabel}>Select</Text>
      </Pressable>
    ) : null;

  const foot = pg.error ? (
    <View style={styles.foot} testID="media-grid-error">
      <Text style={type.caption}>{pg.error}</Text>
      <ActionPill entry={{label: 'Try again'}} scope={scope} onPress={retry} />
    </View>
  ) : pg.loading || pg.jumping ? (
    <View style={styles.foot} testID="media-grid-loading">
      <ActivityIndicator color={accent} />
    </View>
  ) : null;

  // the page before, on its way or failed, above the rows
  const lead = pg.errorPrevious ? (
    <View style={styles.foot} testID="media-grid-error-before">
      <Text style={type.caption}>{pg.errorPrevious}</Text>
      <ActionPill entry={{label: 'Try again'}} scope={scope} onPress={loadPrevious} />
    </View>
  ) : pg.loadingPrevious ? (
    <View style={styles.foot} testID="media-grid-loading-before">
      <ActivityIndicator color={accent} />
    </View>
  ) : null;

  const viewer =
    block.viewer && viewerKey !== null ? (
      <MediaViewer
        block={block}
        entries={entries}
        startKey={viewerKey}
        context={context}
        source={source}
        reduced={reduced}
        more={Boolean(pg.run.next)}
        onEnd={loadMore}
        previous={Boolean(pg.run.previous)}
        onStart={loadPrevious}
        onClose={() => setViewerKey(null)}
      />
    ) : null;

  const emptyText = block.empty !== undefined ? resolve(block.empty, scope) : null;
  return {
    block,
    entries,
    rows,
    layout,
    columns,
    width: available,
    pinch: preferenceKey ? pinchGesture : null,
    cursor: pg.run.next,
    loading: pg.loading,
    error: pg.error,
    loadMore,
    backward,
    hasPrevious: Boolean(pg.run.previous),
    loadingPrevious: pg.loadingPrevious,
    loadPrevious,
    jumpTo,
    origin: pg.run.origin,
    mark,
    anchor: pg.anchor,
    lead,
    renderRow,
    renderTile,
    shelfSize,
    head,
    foot,
    viewer: viewer || menuSheet ? (
      <>
        {viewer}
        {menuSheet}
      </>
    ) : null,
    empty: entries.length ? null : present(emptyText) ? String(emptyText) : 'Nothing here.',
  };
}

const EMPTY: any[] = [];

/** A media-grid drawn in place, inside a page that scrolls as a whole (a card, the picker's
 * old layout, a page with more than one grid): its tiles are revealed a page at a time as the
 * screen nears its end, and its next page loads when all are shown. */
export function MediaGridBlock({block, scope, context}: {block: UiBlock; scope: Scope; context: BlockContext}) {
  const shelf = block.layout === 'row';
  const [shown, setShown] = useState(GRID_PAGE);
  const model = useMediaGrid(block, scope, context, shelf ? Infinity : shown);
  const {onNearEnd} = context;
  const total = model.entries.length;
  const latest = useRef(model);
  latest.current = model;
  useEffect(() => {
    if (shelf || !onNearEnd || (shown >= total && !model.cursor)) {
      return;
    }
    return onNearEnd(() => {
      if (shown < latest.current.entries.length) {
        setShown(current => current + GRID_PAGE);
      } else {
        latest.current.loadMore();
      }
    });
  }, [shelf, onNearEnd, shown, total, model.cursor]);

  if (model.empty !== null) {
    return <Text style={type.caption}>{model.empty}</Text>;
  }
  if (shelf) {
    return <MediaShelf model={model} />;
  }
  const grid = (
    <View style={styles.grid} testID="media-grid" collapsable={false}>
      {model.head}
      {model.lead}
      {model.rows.map(model.renderRow)}
      {model.foot}
      {model.viewer}
    </View>
  );
  return model.pinch ? <GestureDetector gesture={model.pinch}>{grid}</GestureDetector> : grid;
}

/**
 * A shelf (1.2 `layout: "row"`): one row of tiles that scrolls sideways and settles on a tile,
 * with a little of the next one showing. Only the tiles near the screen are mounted; a shelf has
 * no further pages and no selection.
 */
function MediaShelf({model}: {model: MediaGridModel}) {
  const step = model.shelfSize + GAP;
  return (
    <View testID="media-shelf">
      <FlatList
        horizontal
        data={model.entries}
        keyExtractor={entry => entry.key}
        renderItem={({item: entry}) => model.renderTile(entry, model.shelfSize)}
        ItemSeparatorComponent={ShelfGap}
        getItemLayout={(_, index) => ({length: step, offset: step * index, index})}
        snapToInterval={step}
        decelerationRate="fast"
        showsHorizontalScrollIndicator={false}
        initialNumToRender={6}
        windowSize={5}
        style={styles.shelf}
      />
      {model.viewer}
    </View>
  );
}

function ShelfGap() {
  return <View style={styles.shelfGap} />;
}

/**
 * A media-grid that is a page's main content, as the page's own virtualized list: only the
 * rows near the screen are mounted, so a library of any size keeps a bounded number of tiles
 * (and their images) in memory. What the page shows above and below the grid comes in as
 * `header` and `footer`; the next page loads as the list nears its end.
 */
export function VirtualMediaGrid({
  block, scope, context, header, footer, refreshControl, contentContainerStyle, testID,
}: {
  block: UiBlock;
  scope: Scope;
  context: BlockContext;
  header?: React.ReactElement | null;
  footer?: React.ReactElement | null;
  refreshControl?: React.ReactElement<any>;
  contentContainerStyle?: any;
  testID?: string;
}) {
  const model = useMediaGrid(block, scope, context);
  const {layout} = model;
  const getItemLayout = useCallback(
    (_: unknown, index: number) => ({length: layout[index]?.[1] ?? 0, offset: layout[index]?.[0] ?? 0, index}),
    [layout],
  );
  // a new size (a pinch) keeps the item at the top of the screen where it was
  const list = useRef<FlatList<Row>>(null);
  const scrolled = useRef(0);
  // the list sends no scroll for a scroll of ours until it has drawn it: it is where we put it
  const scrollTo = (offset: number) => {
    list.current?.scrollToOffset({offset, animated: false});
    scrolled.current = offset;
  };
  // where the rows begin: below the content's top padding and the header, with its space under it
  const headHeight = useRef(0);
  const flat = StyleSheet.flatten(contentContainerStyle) ?? {};
  const topPadding = Number(flat.paddingTop ?? flat.paddingVertical ?? flat.padding ?? 0) || 0;
  const before = useRef({columns: model.columns, width: model.width, rows: model.rows, layout});
  // where to scroll once the list has its new height: scrolling before that would be cut short
  // at the old, shorter content (fewer columns make the list taller)
  const pending = useRef<number | null>(null);
  const viewport = useRef(0);
  const latest = useRef(model);
  latest.current = model;
  const settle = useCallback((_width?: number, height?: number) => {
    if (pending.current !== null) {
      // a size from before the rows the list now holds (a jump replaced them): the scroll would be
      // undone as they are laid out, so it waits for theirs (the timer's call has no size)
      const rows = latest.current.layout;
      const last = rows[rows.length - 1];
      const end = headHeight.current + (last ? last[0] + last[1] : 0);
      if (height !== undefined && (height < end - 1 || height > end + Math.max(viewport.current, 400))) {
        return;
      }
      const offset = pending.current;
      scrollTo(offset);
      pending.current = null;
      // a jump lands at the top of its run: the page before is due before any scroll
      if (latest.current.hasPrevious && viewport.current && offset - headHeight.current < viewport.current * 1.5) {
        latest.current.loadPrevious();
      }
      return;
    }
    // a page that arrived while the list was already at its end: the next is due now, not
    // only at the person's next scroll
    if (height !== undefined && viewport.current && height - (scrolled.current + viewport.current) < viewport.current * 1.5) {
      latest.current.loadMore();
    }
  }, []);
  useLayoutEffect(() => {
    const previous = before.current;
    before.current = {columns: model.columns, width: model.width, rows: model.rows, layout};
    const y = scrolled.current - headHeight.current;
    // other columns, or the same ones at another width (a turn with a size the person chose):
    // the item at the top stays at the top
    const same = previous.columns === model.columns && previous.width === model.width;
    if (same || y <= 0 || !previous.layout.length) {
      return;
    }
    const anchor = firstEntryFrom(previous.rows, rowAt(previous.layout, y));
    const row = anchor >= 0 ? rowOfEntry(model.rows, anchor) : -1;
    if (row >= 0 && layout[row]) {
      pending.current = layout[row][0] + headHeight.current;
      // onContentSizeChange scrolls once the new height is laid out; this, if it never changes
      const timer = setTimeout(() => settle(), 150);
      return () => clearTimeout(timer);
    }
  }, [model.columns, model.width, model.rows, layout, settle]);
  // after a jump or a refresh (change 20): the anchor's row at the top, or the very top
  const anchorSerial = model.anchor?.serial;
  useLayoutEffect(() => {
    const anchor = latest.current.anchor;
    if (!anchor) {
      return;
    }
    let offset = 0;
    if (anchor.key !== null) {
      const at = latest.current.entries.findIndex(entry => entry.key === anchor.key);
      const row = at >= 0 ? rowOfEntry(latest.current.rows, at) : -1;
      if (row < 0 || !layout[row]) {
        return;
      }
      // a month's heading just above the row comes with it
      const top = row > 0 && latest.current.rows[row - 1]?.kind === 'group' ? row - 1 : row;
      offset = layout[top][0] + headHeight.current;
    }
    pending.current = offset;
    const timer = setTimeout(() => settle(), 150);
    return () => clearTimeout(timer);
    // only a new anchor moves the list
  }, [anchorSerial]);
  // the item at the top of the screen, so a refresh comes back to it
  const markTop = (y: number) => {
    const current = latest.current;
    if (!current.backward || !current.layout.length) {
      return;
    }
    const at = firstEntryFrom(current.rows, rowAt(current.layout, Math.max(0, y - headHeight.current)));
    current.mark(at >= 0 ? current.entries[at]?.key ?? null : null);
  };
  // ---------- the timeline bar (change 20) ----------
  const inset = useFloatingPlayerInset();
  const timeline = block.timeline as {stops?: unknown; at?: unknown} | undefined;
  const stops = useMemo(
    () => (timeline && model.backward && !context.picking && (block.item as any)?.key !== undefined ? readStops(resolve(timeline.stops, scope)) : []),
    [timeline, model.backward, context.picking, block.item, scope],
  );
  const hasBar = stops.length >= 2;
  const labels = useMemo(
    () => (hasBar ? model.entries.map(entry => resolve(timeline!.at, entry.scope)) : []),
    [hasBar, model.entries, timeline],
  );
  const [thumb, setThumb] = useState(0);
  const bar = useRef<TimelineBarHandle>(null);
  // a stop chosen on the bar stays on the thumb while the item it scrolled to is at the top (a row
  // can begin with an item of the stop before), or, for a jump, until the jump has landed
  const hold = useRef<{index: number; key?: string; cursor?: string | null} | null>(null);
  const topEntry = (y: number) => {
    const current = latest.current;
    return current.layout.length ? firstEntryFrom(current.rows, rowAt(current.layout, Math.max(0, y - headHeight.current))) : -1;
  };
  const follow = (y: number, end: boolean) => {
    if (!hasBar) {
      return;
    }
    const current = latest.current;
    const top = topEntry(y);
    const held = hold.current;
    if (held) {
      const keep = held.key !== undefined
        ? current.entries[top]?.key === held.key
        : current.origin !== held.cursor || pending.current !== null;
      if (keep) {
        setThumb(held.index);
        return;
      }
      hold.current = null;
    }
    // the last stop can be too short to reach the top: at the end, the thumb shows the last item's
    const at = end && !current.cursor && current.entries.length ? current.entries.length - 1 : top;
    const index = at >= 0 ? stopIndex(stops, labels[at]) : -1;
    if (index >= 0) {
      setThumb(index);
    }
  };
  const followRef = useRef(follow);
  followRef.current = follow;
  useEffect(() => {
    followRef.current(scrolled.current, false);
  }, [labels]);
  const seekStop = (index: number, final: boolean) => {
    const current = latest.current;
    const target = seekTarget(labels, stops, index, current.origin);
    if (target >= 0) {
      const row = rowOfEntry(current.rows, target);
      if (row >= 0 && current.layout[row]) {
        const top = row > 0 && current.rows[row - 1]?.kind === 'group' ? row - 1 : row;
        scrollTo(current.layout[top][0] + headHeight.current);
        hold.current = {index, key: current.entries[target].key};
      }
      return;
    }
    if (final) {
      hold.current = {index, cursor: stops[index].cursor};
      current.jumpTo(stops[index].cursor);
    }
  };
  const content = (
    <FlatList
      ref={list}
      testID={testID ?? 'media-grid-list'}
      data={model.rows}
      keyExtractor={row => row.id}
      renderItem={({item: row}) => model.renderRow(row)}
      getItemLayout={getItemLayout}
      initialNumToRender={8}
      maxToRenderPerBatch={6}
      updateCellsBatchingPeriod={40}
      windowSize={7}
      removeClippedSubviews
      onEndReachedThreshold={1.5}
      onEndReached={() => model.loadMore()}
      // FlatList reports its end once per content length: after new page data of the same
      // length (a reload), the scroll position itself says when the next page is due. Every
      // scroll: Android drops one that comes within the throttle of the one before, the last of a
      // fling or the list's own shift as rows are put above, which the list waits for to draw
      scrollEventThrottle={16}
      // with pages before (change 20): what is put above keeps the rows on screen in place, held by
      // the first of them on screen; the header (the list's first child) never moves
      maintainVisibleContentPosition={model.backward ? {minIndexForVisible: 1} : undefined}
      onScroll={event => {
        const {layoutMeasurement, contentOffset, contentSize} = event.nativeEvent;
        scrolled.current = contentOffset.y;
        viewport.current = layoutMeasurement.height;
        if (contentSize.height - (contentOffset.y + layoutMeasurement.height) < layoutMeasurement.height * 1.5) {
          model.loadMore();
        }
        markTop(contentOffset.y);
        if (hasBar) {
          follow(contentOffset.y, contentSize.height - (contentOffset.y + layoutMeasurement.height) < 2);
          bar.current?.reveal();
        }
        // an event sent before the rows put above were laid out describes the shorter content of
        // before, its offset not yet moved down with them: it must not load yet another page
        const last = layout[layout.length - 1];
        const current = contentSize.height >= headHeight.current + (last ? last[0] + last[1] : 0) - 1;
        if (current && model.hasPrevious && contentOffset.y - headHeight.current < layoutMeasurement.height * 1.5) {
          model.loadPrevious();
        }
      }}
      keyboardShouldPersistTaps="handled"
      onContentSizeChange={settle}
      refreshControl={refreshControl}
      contentContainerStyle={contentContainerStyle}
      // the timeline bar takes the scroll indicator's place
      showsVerticalScrollIndicator={!hasBar}
      ListHeaderComponent={
        <View style={styles.virtualHead} onLayout={event => (headHeight.current = topPadding + event.nativeEvent.layout.height)}>
          {header}
          {model.empty !== null ? <Text style={type.caption}>{model.empty}</Text> : model.head}
        </View>
      }
      ListFooterComponent={
        <View style={styles.virtualFoot}>
          {model.foot}
          {footer}
        </View>
      }
    />
  );
  const grid = model.pinch ? <GestureDetector gesture={model.pinch}>{content}</GestureDetector> : content;
  return (
    <>
      {hasBar || model.backward ? (
        <View style={styles.timelined}>
          {grid}
          {model.lead ? (
            // the page before, on its way or failed, floats over the list's top: above the rows, it
            // would move them as it comes and goes
            <View pointerEvents="box-none" style={styles.leadOver}>
              <View style={styles.leadPill}>{model.lead}</View>
            </View>
          ) : null}
          {hasBar ? <TimelineBar stops={stops} index={thumb} onSeek={seekStop} bottomInset={inset} ref={bar} /> : null}
        </View>
      ) : (
        grid
      )}
      {model.viewer}
    </>
  );
}

const Tile = memo(function Tile({
  entry, size, textHeight = 0, aspect, round, title, subtitle, subtitleFormat, duration, selectable, selecting, selected,
  accent, onAccent, reduced, onPress, onLongPress, icon, quick, onQuick,
}: {
  entry: Entry; size: number; aspect: number; round: boolean; title: string; subtitle: unknown; subtitleFormat?: string;
  duration: unknown; selectable: boolean; selecting: boolean; selected: boolean; accent: string; onAccent: string;
  reduced: boolean; onPress?: (entry: Entry) => void; onLongPress?: (key: string) => void;
  /** The shared icon drawn without an image (`item.icon`), in place of the image glyph. */
  icon?: string | null;
  /** The tile's quick action (`quick`), drawn in its corner, and how to run it. */
  quick?: any | null;
  onQuick?: (action: UiAction, scope: Scope) => unknown;
  /** A fixed height for the text under the tile, so every row of a grid is as tall. */
  textHeight?: number;
}) {
  const [failed, setFailed] = useState(false);
  const opacity = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  const uri = entry.thumb?.uri;
  useEffect(() => setFailed(false), [uri]);
  // a protected document's thumbnails come from memory, never through the image loader's cache
  const [thumb, unreadable] = useImageSource(entry.thumb);
  const label = [title || (entry.kind === 'video' ? 'Video' : 'Image'), String(entry.index + 1)].join(', ');
  const height = Math.round(size / aspect);
  const content = (
    <>
      <View
        testID={`media-frame-${entry.key}`}
        style={[
          styles.frame,
          {width: size, height},
          round && {borderRadius: size / 2},
          selected && {borderColor: accent, borderWidth: 3},
        ]}>
        {thumb && !failed && !unreadable ? (
          <Animated.View style={[StyleSheet.absoluteFill, {opacity}]}>
            <Image
              source={thumb}
              resizeMode="cover"
              resizeMethod="resize"
              fadeDuration={0}
              style={StyleSheet.absoluteFill}
              onLoad={() => {
                if (!reduced) {
                  Animated.timing(opacity, {toValue: 1, duration: 160, useNativeDriver: true}).start();
                }
              }}
              onError={() => setFailed(true)}
            />
          </Animated.View>
        ) : (
          <Glyph name={icon || 'image'} size={icon ? 28 : 18} color={palette.text3} />
        )}
        {entry.kind === 'video' && (
          <View style={styles.badge} pointerEvents="none">
            <Icon name="play" size={10} color="#fff" />
            {present(duration) && <Text style={styles.badgeText}>{clock(duration)}</Text>}
          </View>
        )}
        {quick && onQuick && (
          <Pressable
            onPress={() => onQuick(quick.action, entry.scope)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={asText(resolve(quick.label, entry.scope))}
            testID={`media-quick-${entry.key}`}
            style={({pressed}) => [styles.quick, quick.style === 'primary' && {backgroundColor: accent}, pressed && styles.pressed]}>
            <Glyph name={quick.icon} size={15} color={quick.style === 'primary' ? onAccent : '#fff'} />
          </Pressable>
        )}
        {selectable && selecting && (
          <View
            style={[styles.check, selected && {backgroundColor: accent, borderColor: accent}]}
            pointerEvents="none"
            testID={selected ? 'media-check-on' : 'media-check'}>
            {selected && <Icon name="check" size={13} color={onAccent} />}
          </View>
        )}
      </View>
      {(textHeight > 0 || title !== '' || present(subtitle)) && (
        <View style={[styles.tileText, {width: size}, textHeight > 0 && {height: textHeight}]}>
          {title !== '' && (
            <Text style={styles.tileTitle} numberOfLines={1}>
              {title}
            </Text>
          )}
          {present(subtitle) && (
            <Text style={type.caption} numberOfLines={1}>
              {formatValue(subtitle, subtitleFormat)}
            </Text>
          )}
        </View>
      )}
    </>
  );
  if (!onPress) {
    return <View accessibilityLabel={label}>{content}</View>;
  }
  return (
    <Pressable
      onPress={() => onPress(entry)}
      onLongPress={onLongPress ? () => onLongPress(entry.key) : undefined}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selectable && selecting ? {selected} : undefined}
      testID={`media-tile-${entry.key}`}
      style={({pressed}) => pressed && styles.pressed}>
      {content}
    </Pressable>
  );
});

export function ActionPill({
  entry, scope, onPress, disabled, dark,
}: {entry: any; scope: Scope; onPress: () => void; disabled?: boolean; dark?: boolean}) {
  const {color: accent, onColor} = useAccent();
  const primary = entry.style === 'primary';
  const danger = entry.style === 'danger';
  const color = primary ? onColor : danger ? palette.danger : palette.text;
  const label = asText(resolve(entry.label, scope));
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{disabled: !!disabled}}
      style={({pressed}) => [
        styles.pill,
        dark && styles.pillDark,
        primary && {backgroundColor: accent},
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}>
      {typeof entry.icon === 'string' && <Glyph name={entry.icon} size={15} color={color} />}
      <Text style={[styles.pillLabel, {color}]}>{label}</Text>
    </Pressable>
  );
}

/** The shared full-screen viewer: swipe between items, a video plays in place (only on the
 * page shown, so swiping away stops it), facts and actions come from the document. */
/** Whether an action's control is drawn: a secure action only where it can run, a section or a
 * sync only where this app opens it (1.2). */
function canRun(context: BlockContext, action: any): boolean {
  if (action?.own !== undefined && !context.hasOwnScreens) {
    return false;  // an own action only where the app has the Satellite's own screens
  }
  const opens = action?.section !== undefined || action?.sync !== undefined || action?.offline !== undefined;
  return (!action?.secure && !opens) || Boolean(context.canRun?.(action));
}

/** An item's image URLs as the grid and the viewer load them: what leaves the image cache when
 * the item leaves (moved somewhere protected). */
function imageUrls(block: UiBlock, source: (template: unknown, scope: Scope) => Source | null) {
  const viewer = (block.viewer ?? {}) as Record<string, any>;
  const item = (block.item ?? {}) as Record<string, any>;
  return (scope: Scope): string[] =>
    [item.image, viewer.image, viewer.video]
      .map(template => source(template, scope)?.uri)
      .filter((uri): uri is string => typeof uri === 'string' && uri.length > 0);
}

export function MediaViewer({
  block, entries, startKey, context, source, reduced, onClose, more = false, onEnd, previous = false, onStart,
}: {
  block: UiBlock; entries: Entry[]; startKey: string; context: BlockContext;
  source: (template: unknown, scope: Scope) => Source | null; reduced: boolean; onClose: () => void;
  /** More items come after these (the grid's next page): swiping near the end loads them. */
  more?: boolean;
  onEnd?: () => void;
  /** Items come before these (the grid's page before, change 20): nearing the first loads them. */
  previous?: boolean;
  onStart?: () => void;
}) {
  const {width, height} = useWindowDimensions();
  const spec = (block.viewer ?? {}) as Record<string, any>;
  // a protected document's viewer: its window can't be captured either
  const guarded = useContext(MemoryImages);
  const [key, setKey] = useState(startKey);
  const [info, setInfo] = useState(false);
  const [busy, setBusy] = useState(false);
  // a zoomed image pans with one finger: the pager's own swipe waits until it is back to size
  const [zoomed, setZoomed] = useState(false);
  const list = useRef<FlatList<Entry>>(null);
  // a video's lighter versions (change 21): what the person chose on this device, the network
  // they are on, and what already failed for the video shown
  const preferences = context.preferences;
  const [choice, setChoice] = useState<string | null>(() => preferences?.peek(VERSION_CHOICE_KEY) ?? null);
  const [metered, setMetered] = useState<boolean | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [failures, setFailures] = useState<{key: string; tried: string[]; play: string | null | undefined}>(
    {key: startKey, tried: [], play: undefined});
  // the floating player steps out of the way while the viewer is open
  useEffect(() => holdPlayerAside(), []);
  const found = entries.findIndex(entry => entry.key === key);
  const lastIndex = useRef(Math.max(0, found));
  // the item shown went away (an action removed it): the next one takes its place
  const index = found >= 0 ? found : Math.min(lastIndex.current, entries.length - 1);
  lastIndex.current = index;
  const current = entries[index];

  useEffect(() => {
    if (!entries.length) {
      onClose();
    } else if (found < 0 && current) {
      setKey(current.key);
    }
  }, [entries.length, found, current, onClose]);

  useEffect(() => {
    if (previous && index <= 1) {
      onStart?.();
    }
  }, [previous, index, onStart]);

  useEffect(() => {
    let alive = true;
    preferences?.get(VERSION_CHOICE_KEY).then(stored => alive && setChoice(stored)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [preferences]);

  // asked again for each video shown: the network may have changed since the last one
  const shownKey = current?.key;
  useEffect(() => {
    let alive = true;
    network.isMetered().then(answer => alive && setMetered(answer)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [shownKey]);

  useEffect(() => {
    if (index >= 0 && entries.length) {
      list.current?.scrollToIndex({index, animated: false});
    }
    // only when the list itself changed under the viewer
  }, [entries.length]);

  if (!current) {
    return null;
  }
  const scope = current.scope;
  const title = spec.title !== undefined ? asText(resolve(spec.title, scope)) : '';
  const subtitle = spec.subtitle !== undefined ? asText(resolve(spec.subtitle, scope)) : '';
  const position = `${index + 1} of ${entries.length}${more ? '+' : ''}`;
  const fields: any[] = (Array.isArray(spec.fields) ? spec.fields : []).filter((field: any) => present(resolve(field.value, scope)));
  const actions: any[] = (Array.isArray(spec.actions) ? spec.actions : []).filter(
    (entry: any) => canRun(context, entry?.action) && (entry.visible === undefined || isVisible(resolve(entry.visible, scope))),
  );
  // a video's lighter versions (change 21): none for an image, a viewer that declares none or
  // an item with an empty list, and then the original plays with no control
  const versions =
    current.kind === 'video' && spec.versions && spec.video !== undefined
      ? listedVersions(resolve(spec.versions.items, scope))
      : [];
  const offered = versions.length > 0;
  const picked = pickVersion(choice, versions, metered);
  const failure = failures.key === current.key ? failures : {key: current.key, tried: [] as string[], play: undefined};
  // what plays: the choice's, or after a source failed, what took its place
  const playing = !offered ? null : failure.play !== undefined ? failure.play : picked.play;
  const playingLabel =
    failure.play === undefined
      ? picked.label
      : failure.play === null
        ? 'Original'
        : versionLabel(versions.find(entry => entry.name === failure.play) ?? {name: failure.play});
  const videoFor = (entry: Entry) =>
    entry.key === current.key && playing !== null
      ? source(spec.versions.video, {...entry.scope, value: playing})
      : source(spec.video, entry.scope);
  // a source that fails gives way once to the other kind: a version that is gone to the
  // original, an original this phone can't play to a version. False when nothing is left.
  const onVideoError = () => {
    const next = afterError(playing, versions, failure.tried);
    setFailures({
      key: current.key,
      tried: [...failure.tried, playing ?? 'original'],
      play: next === null ? failure.play : next === 'original' ? null : next,
    });
    return next !== null;
  };
  const choose = (value: string) => {
    preferences?.set(VERSION_CHOICE_KEY, value);
    setChoice(value);
    setFailures({key: current.key, tried: [], play: undefined});
    setChoosing(false);
  };
  // the viewer is a window of its own over the screen: a locate that opened the folder's page,
  // or a navigate that opened another page, closes it, so that page is what shows (on the web,
  // a new page closes the viewer by itself)
  const runViewerAction = async (action: any) => {
    setBusy(true);
    const ran = await context.runAction(action, scope);
    setBusy(false);
    if (ran && (action?.locate !== undefined || action?.navigate !== undefined)) {
      onClose();
    }
  };

  return (
    <Modal
      visible
      animationType={reduced ? 'none' : 'fade'}
      // Back closes the sheet of choices first, then the viewer
      onRequestClose={() => (choosing ? setChoosing(false) : onClose())}
      statusBarTranslucent>
      <StatusBar barStyle="light-content" />
      {/* a Modal is a window of its own: gestures inside it need their own root */}
      <GestureHandlerRootView style={styles.viewer} testID="media-viewer">
        <SecureWindow secure={guarded} />
        <FlatList
          ref={list}
          data={entries}
          horizontal
          pagingEnabled
          scrollEnabled={!zoomed}
          initialScrollIndex={index}
          getItemLayout={(_, at) => ({length: width, offset: width * at, index: at})}
          keyExtractor={entry => entry.key}
          showsHorizontalScrollIndicator={false}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          onEndReachedThreshold={2}
          onEndReached={() => more && onEnd?.()}
          onMomentumScrollEnd={event => {
            const at = Math.round(event.nativeEvent.contentOffset.x / width);
            if (entries[at]) {
              setKey(entries[at].key);
            }
          }}
          renderItem={({item: entry}) => (
            <ViewerPage
              entry={entry}
              active={entry.key === current.key}
              width={width}
              height={height}
              image={source(spec.image !== undefined ? spec.image : block.item?.image, entry.scope)}
              video={entry.kind === 'video' ? videoFor(entry) : null}
              onVideoError={onVideoError}
              onZoomChange={setZoomed}
            />
          )}
        />
        <View style={styles.viewerTop} pointerEvents="box-none">
          <ViewerButton icon="x" label="Close" onPress={onClose} />
          <View style={styles.viewerHeading}>
            {title !== '' && (
              <Text style={styles.viewerTitle} numberOfLines={1}>
                {title}
              </Text>
            )}
            <Text style={type.caption} numberOfLines={1}>
              {subtitle ? `${subtitle} · ${position}` : position}
            </Text>
          </View>
          {offered && (
            <Pressable
              onPress={() => setChoosing(true)}
              accessibilityRole="button"
              accessibilityLabel={`Quality: ${playingLabel}`}
              accessibilityHint="Chooses the video's quality"
              testID="viewer-version"
              hitSlop={8}
              style={({pressed}) => [styles.viewerPill, pressed && styles.pressed]}>
              <Text style={styles.viewerPillText} numberOfLines={1}>
                {playingLabel}
              </Text>
            </Pressable>
          )}
          {(Array.isArray(spec.fields) && spec.fields.length > 0) && (
            <ViewerButton icon="info" label={info ? 'Hide details' : 'Show details'} active={info} onPress={() => setInfo(value => !value)} />
          )}
        </View>
        <View style={styles.viewerBottom} pointerEvents="box-none">
          {info && fields.length > 0 && (
            <ScrollView style={styles.details} contentContainerStyle={styles.detailsContent} testID="media-details">
              {fields.map((field, at) => {
                const text = formatValue(resolve(field.value, scope), field.format, field.unit !== undefined ? asText(resolve(field.unit, scope)) : undefined);
                const link = field.href !== undefined ? resolveLink(field.href, scope) : null;
                // change 18: a value that shows its path's folder, in whichever Satellite browses files
                const opens = field.action !== undefined && !busy && canRun(context, field.action);
                return (
                  <View key={at} style={styles.detailRow}>
                    <Text style={[type.caption, styles.detailLabel]}>{String(field.label)}</Text>
                    {opens ? (
                      <Text
                        style={[styles.detailValue, styles.detailLink]}
                        accessibilityRole="link"
                        accessibilityHint="Shows it in its folder"
                        onPress={() => void runViewerAction(field.action)}>
                        {text}
                      </Text>
                    ) : link ? (
                      <Text
                        style={[styles.detailValue, styles.detailLink]}
                        accessibilityRole="link"
                        accessibilityHint="Opens in your browser"
                        onPress={() => Linking.openURL(link).catch(() => undefined)}>
                        {text}
                      </Text>
                    ) : (
                      <Text style={styles.detailValue}>{text}</Text>
                    )}
                  </View>
                );
              })}
            </ScrollView>
          )}
          {actions.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.viewerActions}>
              {actions.map((entry, at) => (
                <ActionPill
                  key={at}
                  entry={entry}
                  scope={scope}
                  dark
                  disabled={busy}
                  onPress={async () => {
                    if (entry.action?.secure) {
                      setBusy(true);
                      await context.runSecure?.(entry.action, [scope], imageUrls(block, source));
                      setBusy(false);
                    } else {
                      await runViewerAction(entry.action);
                    }
                  }}
                />
              ))}
            </ScrollView>
          )}
        </View>
        {choosing && offered && (
          <ChoiceSheet
            title="Video quality"
            choices={versionEntries(choice, versions)}
            onChoose={choose}
            onClose={() => setChoosing(false)}
          />
        )}
      </GestureHandlerRootView>
    </Modal>
  );
}

function ViewerPage({
  entry, active, width, height, image, video, onVideoError, onZoomChange,
}: {
  entry: Entry; active: boolean; width: number; height: number; image: Source | null; video: Source | null;
  /** The video could not be played: true when another source takes over (change 21). */
  onVideoError?: () => boolean;
  onZoomChange: (zoomed: boolean) => void;
}) {
  const [failed, setFailed] = useState(false);
  // another source of the same video (a lighter version, change 21) goes on from where this
  // one was, paused if it was: the player is a new one, sought once it has loaded
  const player = useRef<VideoRef>(null);
  const progress = useRef(0);
  // whether the person has it playing: what they asked for, not what the player manages to do
  // (a video that stalls on a slow connection, or is being sought, reports "not playing" too)
  const wasPlaying = useRef(true);
  const buffering = useRef(false);
  const resume = useRef<{at: number; paused: boolean} | null>(null);
  const address = video ? (video as {uri?: string}).uri : undefined;
  const lastAddress = useRef(address);
  if (lastAddress.current !== address) {
    resume.current = active && lastAddress.current !== undefined ? {at: progress.current, paused: !wasPlaying.current} : null;
    lastAddress.current = address;
    // the new player says for itself when it waits
    buffering.current = false;
  }
  useEffect(() => {
    if (!active) {
      // left the screen: it starts over when it comes back
      resume.current = null;
      progress.current = 0;
      wasPlaying.current = true;
      buffering.current = false;
    }
  }, [active]);
  // a protected document's pictures come from memory (videos stream, kept nowhere)
  const [still, unreadable] = useImageSource(video ? entry.thumb : image);
  if (video && active) {
    return (
      <View style={[styles.page, styles.videoPage, {width, height}]}>
        {failed ? (
          <Text style={type.caption}>This video can't be played here.</Text>
        ) : (
          <Video
            key={address}
            ref={player}
            source={video}
            style={styles.media}
            resizeMode="contain"
            controls
            paused={resume.current?.paused ?? false}
            onProgress={event => {
              progress.current = event.currentTime;
            }}
            onBuffer={event => {
              buffering.current = event.isBuffering;
            }}
            onPlaybackStateChanged={event => {
              if (event.isPlaying || (!buffering.current && !event.isSeeking)) {
                wasPlaying.current = event.isPlaying;
              }
            }}
            onLoad={() => {
              const kept = resume.current;
              if (kept && kept.at > 0) {
                player.current?.seek(kept.at);
              }
            }}
            onError={() => {
              if (!onVideoError?.()) {
                setFailed(true);
              }
            }}
          />
        )}
      </View>
    );
  }
  return (
    <View style={[styles.page, {width, height}]}>
      {still && !failed && !unreadable && !video ? (
        // pinch to zoom, then pan with one finger; double tap zooms in or back out
        <ZoomableImage source={still} active={active} onZoomChange={onZoomChange} onError={() => setFailed(true)} />
      ) : still && !failed && !unreadable ? (
        <Image source={still} style={styles.media} resizeMode="contain" onError={() => setFailed(true)} accessibilityIgnoresInvertColors />
      ) : (
        <Icon name="image" size={28} color={palette.text3} />
      )}
      {entry.kind === 'video' && !video && <Text style={[type.caption, styles.missing]}>This video can't be played here.</Text>}
    </View>
  );
}

function ViewerButton({icon, label, onPress, active}: {icon: string; label: string; onPress: () => void; active?: boolean}) {
  const {color: accent, onColor} = useAccent();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={active !== undefined ? {selected: active} : undefined}
      hitSlop={8}
      style={({pressed}) => [styles.viewerButton, active && {backgroundColor: accent}, pressed && styles.pressed]}>
      <Glyph name={icon} size={20} color={active ? onColor : palette.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  timelined: {flex: 1},
  leadOver: {position: 'absolute', top: space.sm, left: 0, right: 0, alignItems: 'center'},
  leadPill: {borderRadius: 999, paddingHorizontal: space.lg, backgroundColor: palette.card},
  grid: {},
  // a shelf runs to the screen's edges, its first tile in line with the page
  shelf: {marginHorizontal: -space.lg, paddingHorizontal: space.lg},
  shelfGap: {width: GAP},
  // its space under it is padding, counted in the height the list's rows begin below
  virtualHead: {gap: space.md, paddingBottom: space.md},
  virtualFoot: {gap: space.md, marginTop: space.md},
  foot: {alignItems: 'center', gap: space.sm, paddingVertical: space.md},
  // rows are spaced by their own padding, so a virtualized list knows each row's height
  row: {flexDirection: 'row', gap: GAP, paddingBottom: GAP},
  group: {
    ...type.caption,
    height: GROUP_HEIGHT,
    paddingBottom: space.xs,
    textAlignVertical: 'bottom',
    color: palette.text2,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  frame: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    backgroundColor: palette.controlStrong,
  },
  badge: {
    position: 'absolute',
    right: 5,
    bottom: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(12,13,15,0.72)',
  },
  badgeText: {color: '#fff', fontSize: 10, fontWeight: '700'},
  quick: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(12,13,15,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: {
    position: 'absolute',
    top: 5,
    left: 5,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.9)',
    backgroundColor: 'rgba(12,13,15,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileText: {paddingTop: 4, paddingHorizontal: 2, paddingBottom: space.sm, gap: 1},
  tileTitle: {...type.caption, color: palette.text, fontWeight: '600'},
  selectButton: {
    alignSelf: 'flex-end',
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: space.lg,
    borderRadius: 999,
    backgroundColor: palette.control,
    marginBottom: space.xs,
  },
  selectionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.lg,
    paddingRight: space.xs,
    paddingVertical: space.xs,
    borderRadius: 999,
    backgroundColor: palette.card,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 16,
    shadowOffset: {width: 0, height: 6},
    elevation: 8,
  },
  selectionCount: {...type.caption, color: palette.text, fontWeight: '700'},
  selectionActions: {gap: space.xs, alignItems: 'center', paddingLeft: space.sm},
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: 40,
    paddingHorizontal: space.lg,
    borderRadius: 999,
    backgroundColor: palette.control,
  },
  pillDark: {backgroundColor: 'rgba(36,37,43,0.92)'},
  pillLabel: {...type.caption, color: palette.text, fontWeight: '600'},
  disabled: {opacity: 0.5},
  pressed: {opacity: 0.75},
  viewer: {flex: 1, backgroundColor: '#08090b'},
  page: {alignItems: 'center', justifyContent: 'center'},
  // the player's own controls sit between the viewer's top bar and its action pills
  videoPage: {paddingTop: 96 + (StatusBar.currentHeight ?? 0), paddingBottom: 120},
  media: {width: '100%', height: '100%'},
  missing: {position: 'absolute', bottom: 120},
  viewerTop: {
    position: 'absolute',
    top: space.xl + (StatusBar.currentHeight ?? 0),
    left: space.lg,
    right: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  viewerHeading: {flex: 1, minWidth: 0},
  viewerTitle: {...type.body, color: palette.text, fontWeight: '600'},
  viewerButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(36,37,43,0.85)',
  },
  // a video's versions (change 21): a pill reading what plays, which opens the choice
  viewerPill: {
    height: 40,
    maxWidth: 160,
    paddingHorizontal: space.lg,
    borderRadius: 20,
    justifyContent: 'center',
    backgroundColor: 'rgba(36,37,43,0.85)',
  },
  viewerPillText: {...type.label, color: palette.text, fontWeight: '600'},
  viewerBottom: {position: 'absolute', left: space.lg, right: space.lg, bottom: space.xl, gap: space.md},
  details: {maxHeight: 280, borderRadius: radii.card, backgroundColor: 'rgba(33,34,40,0.96)'},
  detailsContent: {padding: space.lg, gap: space.sm},
  detailRow: {flexDirection: 'row', gap: space.md},
  detailLabel: {width: 96},
  detailValue: {...type.caption, color: palette.text, flex: 1},
  detailLink: {textDecorationLine: 'underline'},
  viewerActions: {gap: space.sm, paddingHorizontal: space.xs, alignItems: 'center'},
});
