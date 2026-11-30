/**
 * What a media-grid holds (UI contract 1.2, change 20): its run, the pages it loaded in the
 * collection's order, each with the cursor that loaded it (null: the page data's own), and the
 * provider's cursors for the page after the run and the page before it. Without `more.previous`
 * a run is the page data and the pages after it; with it, pages are put before the run, and a
 * jump starts a new run at a cursor. Pure functions: the grid keeps the run, these make the next.
 */
export interface RunPage {
  /** the cursor that loaded it; null: the page data */
  cursor: string | null;
  items: any[];
}

export interface Run {
  pages: RunPage[];
  /** the cursor of the page after the run, null at the collection's end */
  next: string | null;
  /** the cursor of the page before the run, null at the collection's start (or without one) */
  previous: string | null;
  /** the cursor the run began at: null at the page data, undefined once a page was put before
   * it that did not reach the collection's start */
  origin: string | null | undefined;
  /** the page the run began at: pages put before it come first */
  start: number;
}

/** An item's key; `#`-keys (an item without one) are never taken for another item. */
export type KeyOf = (item: any, index: number) => string;

export function startRun(items: any[], next: string | null, previous: string | null, origin: string | null): Run {
  return {pages: [{cursor: origin, items}], next, previous, origin, start: 0};
}

/** How many items were put above the page the run began at (pages before it). */
export function itemsAbove(run: Run): number {
  return run.pages.slice(0, run.start).reduce((sum, page) => sum + page.items.length, 0);
}

export function runItems(run: Run): any[] {
  return run.pages.reduce<any[]>((all, page) => all.concat(page.items), []);
}

/** The items of `items` the run does not hold yet, by key; their indexes count from `offset`. */
function fresh(run: Run, items: any[], offset: number, keyOf: KeyOf): any[] {
  const known = new Set(runItems(run).map((item, index) => keyOf(item, index)));
  return items.filter((item, at) => {
    const key = keyOf(item, offset + at);
    return key.startsWith('#') || !known.has(key);
  });
}

/** The page at `cursor` after the run; a cursor after it that repeats ends the run. */
export function withPageAfter(run: Run, cursor: string, items: any[], next: string | null, keyOf: KeyOf): Run {
  const added = fresh(run, items, runItems(run).length, keyOf);
  return {
    ...run,
    pages: run.pages.concat([{cursor, items: added}]),
    next: next !== null && next !== cursor ? next : null,
  };
}

/** The page at `cursor` before the run. A page that brings nothing new ends the loading before. */
export function withPageBefore(run: Run, cursor: string, items: any[], previous: string | null, keyOf: KeyOf): Run {
  const added = fresh(run, items, 0, keyOf);
  if (!added.length) {
    return {...run, previous: null};
  }
  const before = previous !== null && previous !== cursor ? previous : null;
  return {
    pages: [{cursor, items: added}, ...run.pages],
    next: run.next,
    previous: before,
    origin: before === null ? null : undefined,
    start: run.start + 1,
  };
}

/** The page of the run that holds the item with `key`, or null. */
export function pageHolding(run: Run, key: string, keyOf: KeyOf): RunPage | null {
  let index = 0;
  for (const page of run.pages) {
    for (const item of page.items) {
      if (keyOf(item, index) === key) {
        return page;
      }
      index += 1;
    }
  }
  return null;
}
