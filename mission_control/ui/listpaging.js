// A list that arrives page by page (UI contract 1.2, `more` on a list): the page data holds the
// first page and the provider's cursor for the next; each further page comes from `more.route`
// with that cursor as $value, in the page data's own shape. With `more.previous` (change 20) the
// provider also gives the cursor of the page before, and a jump starts the list at a cursor. The provider owns the cursor - this
// only passes it back. Pure state, no DOM, so mission_control/tests/listpaging.test.mjs can
// check it; the renderer draws the rows and the footer.
import { isSafeRoute, resolve, resolveTemplate } from "./contract.js";

/** What a cursor means: null at the end (none, empty, or the same cursor again, which would
 * only fetch the same page forever). */
function nextCursor(value, previous) {
    return value === null || value === undefined || value === "" || value === previous ? null : value;
}

/** A row's identity, to never show one twice when a provider's pages overlap: its `item.key`
 * binding (1.2) when the block has one, so a row updated in place (`then: "update"`) is still the
 * same row, else the whole row. */
export function rowKey(block, item, scope) {
    if (block && block.item && block.item.key !== undefined) {
        const key = resolve(block.item.key, { ...scope, data: item });
        return key === null || key === undefined || key === "" ? null : String(key);
    }
    try {
        return JSON.stringify(item);
    } catch {
        return null;
    }
}

/**
 * host: {load(route) -> Promise<data>} (a page from the Satellite's own route, with the session).
 * Returns {rows(block, scope), status(block), loadMore(block), loadPrevious(block),
 * jump(block, cursor), mark(block, key), origin(block), reset(), snapshot(), restore()}.
 *
 * What a list holds is its run: pages in the collection's order, each with the cursor that
 * loaded it (the page data's: null). Without `more.previous` the run is the page data's rows
 * and the pages after them, as it always was; with it (change 20) pages can be put before the
 * run, and a jump replaces the run with the page at a cursor.
 */
export function createListPaging(host) {
    let lists = new Map();

    function stateOf(block) {
        let list = lists.get(block);
        if (!list) {
            list = {
                data: null, collection: null, run: [], keys: new Set(), cursor: null, before: null,
                origin: null, scope: null, loading: null, error: null, loadingPrevious: null,
                errorPrevious: null, jumping: null, token: 0, pages: 0, depth: 0, kept: false,
                mark: null, reload: undefined, start: 0,
            };
            lists.set(block, list);
        }
        return list;
    }

    const hasPrevious = (block) => Boolean(block.more && block.more.previous !== undefined);
    const previousOf = (block, scope, current) =>
        hasPrevious(block) ? nextCursor(resolve(block.more.previous, scope), current) : null;
    const flat = (run) => run.reduce((all, page) => all.concat(page.rows), []);

    /** Rows not held yet, by their key (a row without one is always new); their keys are held. */
    function fresh(block, list, rows) {
        const added = [];
        for (const item of rows) {
            const key = rowKey(block, item, list.scope);
            if (key === null || !list.keys.has(key)) {
                if (key !== null) {
                    list.keys.add(key);
                }
                added.push(item);
            }
        }
        return added;
    }

    /** The run starts again from the page data: its rows, its cursors. */
    function startFromData(block, list, scope) {
        list.run = [{ cursor: null, rows: list.data }];
        list.start = 0;
        list.keys = new Set();
        fresh(block, list, list.data);
        list.run[0].rows = list.data;
        list.pages = 0;
        list.cursor = nextCursor(resolve(block.more.cursor, scope), null);
        list.before = previousOf(block, scope, null);
        list.origin = null;
    }

    /** Nothing that is on its way still counts. */
    function drop(list) {
        list.token += 1;
        list.loading = null;
        list.error = null;
        list.loadingPrevious = null;
        list.errorPrevious = null;
        list.jumping = null;
    }

    /** The page of the run that holds the marked row (a list with `previous` only), else -1. */
    function markedPage(block, list) {
        if (!hasPrevious(block) || list.mark === null) {
            return -1;
        }
        return list.run.findIndex((page) => page.rows.some((item) => rowKey(block, item, list.scope) === list.mark));
    }

    /** The page data changed (first load, a refresh, another folder): the list starts again
     * from it. A refresh of the same collection loads as many pages again as were loaded - from
     * the page that held the marked row when it was not the page data's. */
    function adopt(block, list, base, scope) {
        const collection = resolveTemplate(block.more.route, { ...scope, value: "" });
        const same = collection === list.collection && list.data !== null;
        const keyOf = (item) => rowKey(block, item, scope);
        if (same && list.kept) {
            // back on a page whose rows were kept (restore): its first page is the fresh one, the
            // pages loaded after it stay where they are, so the place the person left is still there
            list.kept = false;
            list.data = base;
            const own = list.run.findIndex((page) => page.cursor === null);
            if (own !== -1) {
                list.run[own] = { cursor: null, rows: base };
                list.keys = new Set(base.map(keyOf).filter((key) => key !== null));
                list.run = list.run.map((page, index) => index === own ? page : {
                    ...page,
                    rows: page.rows.filter((item) => {
                        const key = keyOf(item);
                        if (key === null) {
                            return true;
                        }
                        if (list.keys.has(key)) {
                            return false;
                        }
                        list.keys.add(key);
                        return true;
                    }),
                });
            }
            drop(list);
            return;
        }
        const marked = same ? markedPage(block, list) : -1;
        const from = marked === -1 ? 0 : marked;
        const after = same ? Math.max(0, list.run.length - 1 - from) : 0;
        list.kept = false;
        list.data = base;
        list.collection = collection;
        drop(list);  // any page still on its way belongs to the old data
        if (same && hasPrevious(block) && list.run[from] && list.run[from].cursor !== null) {
            // the run stays on screen until the page that held the marked row (else its first
            // page) is loaded again
            list.reload = list.run[from].cursor;
            list.depth = after;
            return;
        }
        list.reload = undefined;
        list.scope = scope;
        startFromData(block, list, scope);
        list.depth = after;
    }

    /** Every row to draw now: the run's, in order. */
    function rows(block, scope) {
        const resolved = Array.isArray(block.items) ? block.items : resolve(block.items, scope);
        const base = Array.isArray(resolved) ? resolved : [];
        if (!block.more) {
            return base;
        }
        const list = stateOf(block);
        list.scope = scope;
        if (list.data !== base) {
            adopt(block, list, base, scope);
        }
        return flat(list.run);
    }

    /** {more, loading, error, restoring, previous, loadingPrevious, errorPrevious, jumping,
     * reload, above}: whether there is a next page, one is on its way, the last one failed, a
     * refresh is still loading back the pages it had; the same for the page before; a jump on
     * its way; the cursor a refresh waits to be jumped to (undefined when none); and how many
     * rows were put above the page the run began at. */
    function status(block) {
        const list = stateOf(block);
        return {
            more: Boolean(list.cursor),
            loading: Boolean(list.loading),
            error: list.error,
            restoring: list.reload !== undefined || (list.depth > list.pages && Boolean(list.cursor)),
            previous: Boolean(list.before),
            loadingPrevious: Boolean(list.loadingPrevious),
            errorPrevious: list.errorPrevious,
            jumping: Boolean(list.jumping),
            reload: list.reload,
            above: list.run.slice(0, list.start).reduce((sum, page) => sum + page.rows.length, 0),
        };
    }

    /** A page's route, or a refusal when it points outside its Satellite. */
    function fetchPage(block, list, cursor) {
        const route = resolveTemplate(block.more.route, { ...list.scope, value: cursor });
        return isSafeRoute(route) ? host.load(route) : Promise.reject(new Error("That page points outside its Satellite."));
    }

    const pageScope = (list, data) => ({ ...list.scope, data: data || {}, page: data || {} });
    const itemsOf = (block, scope) => {
        const resolved = resolve(block.items, scope);
        return Array.isArray(resolved) ? resolved : [];
    };

    /** Loads the next page, one at a time; a page that arrives after the data changed is
     * dropped. Resolves with the rows it added (an empty list when there were none, it was
     * dropped or it failed). */
    function loadMore(block) {
        const list = stateOf(block);
        if (!block.more || !list.cursor || !host.load || list.jumping || list.reload !== undefined) {
            return Promise.resolve([]);
        }
        if (list.loading) {
            return list.loading.then(() => []);
        }
        const token = list.token;
        const cursor = list.cursor;
        list.error = null;
        list.loading = fetchPage(block, list, cursor)
            .then((data) => {
                if (token !== list.token) {
                    return [];
                }
                const scope = pageScope(list, data);
                const added = fresh(block, list, itemsOf(block, scope));
                list.run.push({ cursor, rows: added });
                list.cursor = nextCursor(resolve(block.more.cursor, scope), list.cursor);
                list.pages += 1;
                list.loading = null;
                return added;
            })
            .catch((error) => {
                if (token === list.token) {
                    list.loading = null;
                    list.error = (error && error.message) || "The next rows could not be loaded.";
                }
                return [];
            });
        return list.loading;
    }

    /** Loads the page before the run (`more.previous`, change 20), one at a time, and puts it
     * before the run. A page that brings nothing new ends the loading before. Resolves with the
     * rows it put before the run. */
    function loadPrevious(block) {
        const list = stateOf(block);
        if (!hasPrevious(block) || !list.before || !host.load || list.jumping || list.reload !== undefined) {
            return Promise.resolve([]);
        }
        if (list.loadingPrevious) {
            return list.loadingPrevious.then(() => []);
        }
        const token = list.token;
        const cursor = list.before;
        list.errorPrevious = null;
        list.loadingPrevious = fetchPage(block, list, cursor)
            .then((data) => {
                if (token !== list.token) {
                    return [];
                }
                const scope = pageScope(list, data);
                const added = fresh(block, list, itemsOf(block, scope));
                const before = added.length ? previousOf(block, scope, cursor) : null;
                if (added.length) {
                    list.run.unshift({ cursor, rows: added });
                    list.start += 1;  // the page the run began at is one further down
                }
                list.before = before;
                // the run begins at the collection's start only when the provider says so
                list.origin = before === null && added.length ? null : undefined;
                list.loadingPrevious = null;
                return added;
            })
            .catch((error) => {
                if (token === list.token) {
                    list.loadingPrevious = null;
                    list.errorPrevious = (error && error.message) || "The rows before could not be loaded.";
                }
                return [];
            });
        return list.loadingPrevious;
    }

    /** Replaces the run with the page at `cursor` (null: the page data's own rows and cursors).
     * Of two jumps only the last one counts, and a page on its way when it starts is dropped.
     * Resolves with the run's rows: null when a later jump or new data took over (nothing to
     * draw), an empty list when it failed (the run is then as it was, with the error). */
    function jump(block, cursor) {
        const list = stateOf(block);
        if (!block.more || list.data === null) {
            return Promise.resolve([]);
        }
        const depth = list.reload !== undefined && cursor === list.reload ? list.depth : 0;
        drop(list);
        list.reload = undefined;
        list.depth = depth;
        if (cursor === null || cursor === undefined || cursor === "") {
            startFromData(block, list, list.scope);
            return Promise.resolve(flat(list.run));
        }
        if (!host.load) {
            return Promise.resolve([]);
        }
        const token = list.token;
        list.jumping = fetchPage(block, list, cursor)
            .then((data) => {
                if (token !== list.token) {
                    return null;
                }
                const scope = pageScope(list, data);
                list.keys = new Set();
                list.run = [{ cursor, rows: fresh(block, list, itemsOf(block, scope)) }];
                list.start = 0;
                list.pages = 0;
                list.cursor = nextCursor(resolve(block.more.cursor, scope), cursor);
                list.before = previousOf(block, scope, cursor);
                list.origin = cursor;
                list.jumping = null;
                return flat(list.run);
            })
            .catch((error) => {
                if (token !== list.token) {
                    return null;
                }
                list.jumping = null;
                list.error = (error && error.message) || "Those rows could not be loaded.";
                return [];
            });
        return list.jumping;
    }

    /** The row at the top of the screen (its key), so a refresh comes back to its page. */
    function mark(block, key) {
        stateOf(block).mark = key === null || key === undefined ? null : String(key);
    }

    /** The cursor the run began at: null at the collection's start, undefined once a page was
     * put before it that did not reach the start. */
    function origin(block) {
        return stateOf(block).origin;
    }

    function reset() {
        lists = new Map();
    }

    const copy = (list) => ({
        ...list, run: list.run.map((page) => ({ ...page, rows: page.rows.slice() })), keys: new Set(list.keys),
    });

    /** What every list has loaded, to come back to (a history entry left): its rows, keys and
     * cursors, without what is on its way. */
    function snapshot() {
        const kept = new Map();
        for (const [block, list] of lists) {
            if (list.data !== null) {
                kept.set(block, {
                    ...copy(list), loading: null, error: null, loadingPrevious: null, errorPrevious: null,
                    jumping: null, reload: undefined, depth: 0, kept: true,
                });
            }
        }
        return kept;
    }

    /** Back to a snapshot: the lists show what they had, and the page data that arrives next
     * refreshes their first page without dropping the pages loaded after it. */
    function restore(kept) {
        lists = new Map();
        for (const [block, list] of kept || []) {
            lists.set(block, { ...copy(list), token: list.token + 1 });
        }
    }

    return { rows, status, loadMore, loadPrevious, jump, mark, origin, reset, snapshot, restore };
}
