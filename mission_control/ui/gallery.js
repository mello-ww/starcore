// The media-grid block (UI contract 1.2) and its shared viewer, for Mission Control's renderer.
//
// A grid of images and videos from a Satellite's own routes: tiles in groups, revealed a page
// at a time as the grid scrolls into view, a selection with the document's actions, and a
// full-screen viewer with the document's facts and actions on the item shown. It knows the
// contract, never a Satellite: everything it shows and does comes from the block.

import { formatValue, ICONS, isSafeRoute, isVisible, resolve, resolveLink, resolveTemplate } from "./contract.js";
import { icon } from "./icons.js";
import { justifyAround, justifyRows, clampRatio } from "./justified.js";
import { createListPaging } from "./listpaging.js";
import { openMenu } from "./menu.js";
import { slideSelection } from "./motion.js";
import { createTimelineBar, firstLoaded, readStops, stopIndex } from "./timeline.js";
import { afterError, isMetered, pickVersion, VERSION_CHOICE_KEY, versionEntries } from "./versions.js";

// tiles revealed at a time: enough for a first screen, little enough to paint at once
export const GRID_PAGE = 60;
// tiles per chunk of the grid: the browser skips laying out and painting a chunk off screen
export const CHUNK = 60;
/** The thumbnail sizes a person can choose between; the document's `size` is the default. */
export const GRID_SIZES = ["small", "medium", "large"];

/** A natural grid's row height per size (UI contract 1.2, change 20): the tile widths of ui.css's
 * --ui-tile, which a narrow screen or a short window makes smaller. */
export const GRID_TARGETS = { small: 96, medium: 132, large: 200 };
// rows per chunk of a natural grid: the browser skips laying out and painting a chunk off screen
const ROW_CHUNK = 20;

/** Where a group's rows turn from upward to downward (change 20): the number of its tiles
 * put above the page the run began at. `first`: the group's first tile, `length`: its tiles,
 * `above`: the tiles put above that page. */
export function runAnchor(first, length, above) {
    return Math.min(length, Math.max(0, above - first));
}

/** The leading rows of a group that tiles added after it leave as they are: all of them but
 * a short last row laid downward. `back`: the rows laid upward, above the anchor. */
export function keptRows(rows, back) {
    const last = rows[rows.length - 1];
    return rows.length - (rows.length > back && !last.full ? 1 : 0);
}

/** The height a natural grid's rows aim for: its size's, the grid's whole width for `full`. */
export function rowTarget(size, width) {
    return size === "full" ? width : (GRID_TARGETS[size] || GRID_TARGETS.medium);
}

/** Where a person's choice of a grid's size is kept (per Satellite, by the renderer; per server
 * by being this server's own Mission Control). */
export function gridSizeKey(block) {
    return `media-grid:${typeof block.id === "string" && block.id ? block.id : "grid"}:size`;
}

/** The size a grid shows at: the person's choice when it is one of GRID_SIZES, else the
 * document's own. */
export function gridSize(block, chosen) {
    return GRID_SIZES.includes(chosen) ? chosen : (block.size || "medium");
}

/** Where the timeline bar's stop `index` begins in the loaded run (`labels`, each item's stop):
 * its first item's index when that item is known to be loaded, else -1. `origin` is the cursor
 * the run began at (null: the page data, which opens at the first stop; undefined: unknown). */
export function seekTarget(labels, stops, index, origin) {
    const stop = stops[index];
    if (!stop) {
        return -1;
    }
    let opensAt = null;
    if (origin === null) {
        opensAt = stops.length ? stops[0].label : null;
    } else if (origin !== undefined) {
        const opening = stops.find((entry) => entry.cursor === origin);
        opensAt = opening ? opening.label : null;
    }
    return firstLoaded(labels, stop.label, opensAt);
}

/** The item whose stop the timeline bar's thumb shows: the one at the top of the screen
 * (`top`, -1 for none), or the run's last of `count` once the scroller is at its end with
 * nothing after it, as the last stop can be too short to reach the top. */
export function thumbItem(top, count, atEnd) {
    return atEnd && count > 0 ? count - 1 : top;
}

// the timeline bar keeps clear of the selection bar above it and of the scroller's bottom edge
const BAR_INSET = 80;

/** The element whose scrolling moves `node`: its nearest scrolling ancestor, or the page. */
function scrollerOf(node) {
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const overflow = getComputedStyle(parent).overflowY;
        if ((overflow === "auto" || overflow === "scroll") && parent.scrollHeight > parent.clientHeight) {
            return parent;
        }
    }
    return document.scrollingElement || document.documentElement;
}

/** Runs `change` and scrolls `wrapper`'s scroller back so the tile that was at the top of the
 * screen stays where it was. */
function keepTopTile(wrapper, change) {
    const anchor = [...wrapper.querySelectorAll(".ui-media-tile")].find((tile) => tile.getBoundingClientRect().bottom > 0);
    const before = anchor ? anchor.getBoundingClientRect().top : 0;
    change();
    if (anchor && anchor.isConnected) {
        const moved = anchor.getBoundingClientRect().top - before;
        if (moved) {
            scrollerOf(wrapper).scrollTop += moved;
        }
    }
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
        node.className = className;
    }
    if (text !== undefined && text !== null) {
        node.textContent = String(text);
    }
    return node;
}

// `own`: the document's own icons (UI contract 1.2), which a name may also be one of
function drawGlyph(name, size = 18, own = null) {
    return icon(name, size, own) || el("span");
}

/** The action a tile runs: the grid's `action`, else the first `open` entry whose `visible`
 * holds and that `canRun` here (an own action needs an own interface) - or null. */
export function tileAction(block, scope, canRun) {
    if (block.action) {
        return block.action;
    }
    for (const entry of Array.isArray(block.open) ? block.open : []) {
        const shown = entry.visible === undefined || isVisible(resolve(entry.visible, scope));
        if (shown && entry.action && canRun(entry.action)) {
            return entry.action;
        }
    }
    return null;
}

/** Which way a one-finger swipe moves the viewer: 1 (to the left: the next item), -1 (to the
 * right: the previous one) or 0. A deliberate sideways swipe only - over 40 px and well wider
 * than tall - so a tap or a scroll moves nothing. */
export function swipeStep(deltaX, deltaY) {
    if (Math.abs(deltaX) > 40 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
        return deltaX < 0 ? 1 : -1;
    }
    return 0;
}

/** A tile's quick action (`quick`): the first entry whose `visible` holds and that `canRun`
 * here - a small button in the tile's corner - or null. */
export function quickAction(block, scope, canRun) {
    for (const entry of Array.isArray(block.quick) ? block.quick : []) {
        const shown = entry.visible === undefined || isVisible(resolve(entry.visible, scope));
        if (shown && entry.action && canRun(entry.action)) {
            return entry;
        }
    }
    return null;
}

/** The icon an item without an image shows (`item.icon`): a shared one, or one of the
 * document's own (`own`, UI contract 1.2) - else null. */
export function tileIcon(block, scope, own = null) {
    const name = block.item && block.item.icon !== undefined ? resolve(block.item.icon, scope) : null;
    return typeof name === "string" && (ICONS.has(name) || Boolean(own && Object.hasOwn(own, name))) ? name : null;
}

/** What a tile's `kind` resolves to: "video", or "image" for anything else. */
export function mediaKind(value) {
    return value === "video" ? "video" : "image";
}

/** A stable key for an item: its `key` binding, else its position. */
export function itemKey(block, item, index, scope) {
    const key = block.item && block.item.key !== undefined ? resolve(block.item.key, { ...scope, data: item }) : null;
    return key === null || key === undefined || key === "" ? `#${index}` : String(key);
}

/** "1:05" for a video tile's badge. */
export function clock(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = String(total % 60).padStart(2, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/**
 * host: {satelliteBase, runAction(action, scope), openMenu(block, item, scope, at) (a tile's
 * `menu`), afterSelection(then), setNotice(text, kind),
 * load(route) -> Promise<data> (a page of a grid's `more`, from the Satellite's own route)},
 * and for the media picker `picking: {multiple, onChange(selectedItems)}`: every tile then
 * selects (one at a time unless `multiple`), and the picker draws its own bar.
 * Returns {render(block, scope), afterRender(), reset(), dispose()}.
 */
export function createGallery(host) {
    const picking = host.picking || null;
    // every icon here may be one of the document's own (host.icons(), UI contract 1.2)
    const glyph = (name, size) => drawGlyph(name, size, typeof host.icons === "function" ? host.icons() : null);
    let grids = new WeakMap();
    // paging (`more`) is the list's own: its pages, cursor, stale-page token and refresh depth
    const paging = createListPaging(host);
    // the one viewer a page can have open: {block, key, index, overlay, stageKey}
    let viewer = null;
    let returnFocus = null;
    // what stops each grid's watch of the scroll (the top item's mark), to stop them all on reset
    const watchers = new Set();

    function gridState(block) {
        let entry = grids.get(block);
        if (!entry) {
            entry = {
                shown: GRID_PAGE, selected: new Set(), chosen: new Map(), selecting: Boolean(picking), items: [], keys: [],
                scope: null, tiles: new Map(), bar: null,
                // the page data the grid last adopted, and its collection (`more`'s route); the
                // pages themselves are the shared list paging's
                base: null, collection: null,
                // with `more.previous` (change 20): the key at the top of the screen, and the
                // cursor of a jump that failed (its "Try again")
                mark: null, failedJump: undefined, measure: null,
                dom: null,
            };
            grids.set(block, entry);
        }
        return entry;
    }

    function source(template, scope) {
        if (template === undefined) {
            return null;
        }
        const route = resolveTemplate(template, scope);
        return route && isSafeRoute(route) ? `${host.satelliteBase}/${route}` : null;
    }

    // `placeholder`: the shared icon shown without an image (an item's `icon`), else the image glyph
    function frame(url, className, alt, placeholder = "image") {
        const holder = el("div", `${className} ui-media-frame is-loading`);
        const failed = () => {
            holder.classList.remove("is-loading");
            holder.classList.add("is-empty");
            holder.replaceChildren(glyph(placeholder, placeholder === "image" ? 18 : 28));
        };
        if (!url) {
            failed();
            return holder;
        }
        const image = el("img");
        image.loading = "lazy";
        image.decoding = "async";
        image.alt = alt || "";
        image.draggable = false;
        image.addEventListener("load", () => holder.classList.remove("is-loading"), { once: true });
        image.addEventListener("error", failed, { once: true });
        image.src = url;
        holder.appendChild(image);
        return holder;
    }

    // ---------- the grid ----------

    /** The page data changed (first load, a refresh, another filter): the grid starts again from
     * it. A refresh of the same collection keeps its size, scroll position and selection while
     * the paging loads back the pages it had. */
    function adopt(block, grid, base, scope) {
        const collection = block.more ? resolveTemplate(block.more.route, { ...scope, value: "" }) : null;
        const same = collection === grid.collection && grid.base !== null;
        grid.base = base;
        grid.collection = collection;
        if (!same) {
            grid.shown = GRID_PAGE;
            grid.selected.clear();
            grid.chosen.clear();
            if (!picking) {
                grid.selecting = false;
            }
        }
    }

    /** A selection keeps what is still there once everything that was loaded is loaded again. */
    function pruneSelection(block, grid) {
        // with a page before (change 20) a jump keeps the selection: what is selected need not be
        // in the run
        if (paging.status(block).restoring || (block.more && block.more.previous !== undefined)) {
            return;
        }
        const present = new Set(grid.keys);
        for (const key of [...grid.selected]) {
            if (!present.has(key)) {
                grid.selected.delete(key);
                grid.chosen.delete(key);
            }
        }
    }

    function collect(block, grid) {
        grid.items = paging.rows(block, grid.scope);
        grid.keys = grid.items.map((item, index) => itemKey(block, item, index, grid.scope));
        grid.items.forEach((item, index) => {
            if (grid.chosen.has(grid.keys[index])) {
                grid.chosen.set(grid.keys[index], item);  // the selection follows fresh data
            }
        });
    }

    /** Loads the next page through the block's `more` (the shared paging: once at a time, a page
     * that arrives after the data changed is dropped). Resolves when it is in (or failed). */
    async function loadMore(block, grid) {
        const before = paging.status(block);
        if (!block.more || !before.more || !host.load) {
            return false;
        }
        const from = grid.items.length;
        const pending = paging.loadMore(block);
        drawFooter(block, grid);
        const added = await pending;
        if (before.loading) {
            return added.length > 0;  // the call that started it does the drawing
        }
        collect(block, grid);
        pruneSelection(block, grid);
        reveal(block, grid, from, grid.items.length);
        const status = paging.status(block);
        if (added.length && status.restoring) {
            return loadMore(block, grid);  // back to where a refresh found the grid
        }
        release(grid);
        drawFooter(block, grid);
        if (added.length && viewer && viewer.block === block) {
            afterRender();  // the viewer finds its item again, wherever it now is
        }
        return added.length > 0;
    }

    /** Appends tiles [from, to) to the grid on screen, and moves its "more" sentinel. */
    function reveal(block, grid, from, to) {
        const dom = grid.dom;
        if (!dom) {
            return;
        }
        const end = Math.min(to, grid.items.length);
        for (let index = from; index < end; index += 1) {
            appendTile(block, grid, index, dom.body, dom.groups);
        }
        if (dom.runs) {
            layoutRuns(block, grid, false);
        }
        grid.shown = Math.max(grid.shown, end);
        drawFooter(block, grid);
        rearm(block, grid);
    }

    /** An observer reports only changes: when the end is still near after new tiles came in,
     * observing it again reports that, and the next tiles (or page) follow. */
    function rearm(block, grid) {
        const dom = grid.dom;
        if (dom && dom.observer && (grid.shown < grid.items.length || paging.status(block).more)) {
            dom.observer.unobserve(dom.sentinel);
            dom.observer.observe(dom.sentinel);
        }
    }

    /** What sits under the grid: nothing, a sentinel that loads more as it comes near, a
     * quiet "Loading…", or the error with a way to try again. */
    function drawFooter(block, grid) {
        const dom = grid.dom;
        if (!dom) {
            return;
        }
        dom.footer.replaceChildren();
        const state = paging.status(block);
        const pending = grid.shown < grid.items.length || state.more;
        dom.footer.hidden = !pending && !state.error;
        if (state.error) {
            dom.footer.appendChild(el("p", "ui-text ui-text-caption", state.error));
            const retry = el("button", "ui-pill", "Try again");
            retry.type = "button";
            retry.addEventListener("click", () => (grid.failedJump !== undefined
                ? jumpTo(block, grid, grid.failedJump) : loadMore(block, grid)));
            dom.footer.appendChild(retry);
        } else if (state.loading || state.jumping) {
            const note = el("p", "ui-text ui-text-caption ui-media-grid-loading", "Loading…");
            note.setAttribute("role", "status");
            dom.footer.appendChild(note);
        }
    }

    function more(block, grid) {
        if (grid.shown < grid.items.length) {
            reveal(block, grid, grid.shown, grid.shown + GRID_PAGE);
        } else if (paging.status(block).more && !paging.status(block).error) {
            loadMore(block, grid);
        }
    }

    /** Above the grid, with `more.previous`: nothing, a quiet "Loading…" while the page before
     * is on its way, or its error with a way to try again. The tile at the top of the screen
     * does not move when it appears or goes. */
    function drawHeader(block, grid) {
        const dom = grid.dom;
        if (!dom || !dom.header) {
            return;
        }
        const top = topKey(grid);
        keepTile(grid, top === null ? [] : [top], () => fillHeader(block, grid, dom));
    }

    function fillHeader(block, grid, dom) {
        dom.header.replaceChildren();
        const state = paging.status(block);
        dom.header.hidden = !state.loadingPrevious && !state.errorPrevious;
        if (state.errorPrevious) {
            dom.header.appendChild(el("p", "ui-text ui-text-caption", state.errorPrevious));
            const retry = el("button", "ui-pill", "Try again");
            retry.type = "button";
            retry.addEventListener("click", () => loadEarlier(block, grid));
            dom.header.appendChild(retry);
        } else if (state.loadingPrevious) {
            const note = el("p", "ui-text ui-text-caption ui-media-grid-loading", "Loading…");
            note.setAttribute("role", "status");
            dom.header.appendChild(note);
        }
    }

    /** The start of the grid came near: the page before, when there is one. */
    function earlier(block, grid) {
        const state = paging.status(block);
        if (state.previous && !state.loadingPrevious && !state.errorPrevious) {
            loadEarlier(block, grid);
        }
    }

    /** Loads the page before the run and puts its tiles before the others; what is on screen
     * does not move (the scroller follows the tile at the top, in the same frame). */
    async function loadEarlier(block, grid) {
        const state = paging.status(block);
        if (!state.previous || state.jumping || state.reload !== undefined || !host.load) {
            return false;
        }
        const pending = paging.loadPrevious(block);
        drawHeader(block, grid);
        const added = await pending;
        if (state.loadingPrevious) {
            return added.length > 0;  // the call that started it does the drawing
        }
        if (added.length) {
            const top = topKey(grid);
            collect(block, grid);
            grid.shown += added.length;
            keepTile(grid, top === null ? [] : [top], () => redraw(block, grid));
            if (viewer && viewer.block === block) {
                viewer.index = grid.keys.indexOf(viewer.key);
                drawViewer();
            }
        }
        drawHeader(block, grid);
        rearmBefore(block, grid);
        return added.length > 0;
    }

    /** As `rearm`, for the start of the grid: still near after a page was put before the run, or
     * after a jump, the page before follows. */
    function rearmBefore(block, grid) {
        const dom = grid.dom;
        if (dom && dom.observer && dom.before && paging.status(block).previous) {
            dom.observer.unobserve(dom.before);
            dom.observer.observe(dom.before);
        }
    }

    /** Replaces what the grid holds with the page at `cursor` (null: the page data's own) and
     * shows it from the top; with `keys`, the first of them still drawn stays where the first
     * one was instead (a refresh). Resolves with whether it was drawn: not when a later jump
     * took over, nor when it failed (the footer then says why, with "Try again"). */
    async function jumpTo(block, grid, cursor, keys = null) {
        grid.failedJump = undefined;
        const pending = paging.jump(block, cursor);
        drawFooter(block, grid);
        const rows = await pending;
        const state = paging.status(block);
        // a later jump (or new data) took over: it draws, not this one
        if (rows === null || state.jumping) {
            return false;
        }
        if (state.error && !rows.length) {
            grid.failedJump = cursor;
            drawFooter(block, grid);
            return false;
        }
        collect(block, grid);
        grid.shown = keys ? grid.items.length : Math.min(GRID_PAGE, grid.items.length);
        if (keys) {
            // a refresh: the grid keeps its height until the pages it had are back, so the item
            // at the top of the screen can stay where it was
            keepTile(grid, keys, () => redraw(block, grid, true));
            if (!state.restoring) {
                release(grid);
            }
        } else {
            redraw(block, grid);
            const dom = grid.dom;
            if (dom && dom.body.isConnected) {
                scrollToTop(grid, dom.body);
            }
        }
        if (viewer && viewer.block === block) {
            afterRender();
        }
        if (state.restoring && !state.loading) {
            loadMore(block, grid);
        }
        return true;
    }

    /** A refresh found the grid away from the page data: the page that held the item at the top
     * of the screen is loaded again, and that item (or the next one still there) stays put. */
    function reloadAt(block, grid, cursor) {
        const at = grid.mark === null ? -1 : grid.keys.indexOf(grid.mark);
        return jumpTo(block, grid, cursor, at === -1 ? [] : grid.keys.slice(at));
    }

    /** Draws the grid's tiles again for its run (a page put before it, a jump), moving the
     * tiles it already has rather than drawing them again. `hold`: the grid keeps at least its
     * height until `release`. */
    function redraw(block, grid, hold = false) {
        const dom = grid.dom;
        if (!dom) {
            return;
        }
        const old = grid.tiles;
        grid.tiles = new Map();
        dom.groups = { label: undefined, cells: null, count: 0 };
        if (dom.runs) {
            dom.runs = [];
        }
        // the body keeps its height while it is rebuilt, so the scroller keeps its scroll bar and
        // the rows are laid out at the width they will have
        dom.body.style.minHeight = `${dom.body.offsetHeight}px`;
        dom.body.replaceChildren();
        const end = Math.min(grid.shown, grid.items.length);
        for (let index = 0; index < end; index += 1) {
            appendTile(block, grid, index, dom.body, dom.groups, old);
        }
        if (dom.runs) {
            layoutRuns(block, grid, true);
        }
        if (!hold) {
            release(grid);
        }
        drawFooter(block, grid);
        drawHeader(block, grid);
        rearm(block, grid);
        rearmBefore(block, grid);
    }

    /** The grid's height is its tiles' again. */
    function release(grid) {
        if (grid.dom) {
            grid.dom.body.style.minHeight = "";
        }
    }

    /** The key of the first tile on the screen: tiles are in the run's order, so a binary search
     * reads a few of them. */
    function topKey(grid) {
        const count = Math.min(grid.shown, grid.keys.length);
        if (!grid.wrapper || !grid.wrapper.isConnected || !count) {
            return null;
        }
        const scroller = scrollerOf(grid.wrapper);
        const page = scroller === document.scrollingElement || scroller === document.documentElement;
        const top = page ? 0 : scroller.getBoundingClientRect().top;
        let low = 0;
        let high = count - 1;
        let found = null;
        while (low <= high) {
            const middle = (low + high) >> 1;
            const tile = grid.tiles.get(grid.keys[middle]);
            if (tile && tile.getBoundingClientRect().bottom > top) {
                found = middle;
                high = middle - 1;
            } else {
                low = middle + 1;
            }
        }
        return found === null ? null : grid.keys[found];
    }

    /** Runs `change`, then scrolls the grid's scroller so the first of `keys` still drawn sits
     * where the first one was. */
    function keepTile(grid, keys, change) {
        const anchor = keys.length ? grid.tiles.get(keys[0]) : null;
        const before = anchor && anchor.isConnected ? anchor.getBoundingClientRect().top : null;
        change();
        if (before === null) {
            return;
        }
        for (const key of keys) {
            const tile = grid.tiles.get(key);
            if (tile && tile.isConnected) {
                const moved = tile.getBoundingClientRect().top - before;
                if (moved) {
                    scrollerOf(grid.wrapper).scrollTop += moved;
                }
                return;
            }
        }
    }

    /** Scrolls the grid's scroller so `node` sits at its top. */
    function scrollToTop(grid, node) {
        const scroller = scrollerOf(grid.wrapper);
        const page = scroller === document.scrollingElement || scroller === document.documentElement;
        scroller.scrollTop += node.getBoundingClientRect().top - (page ? 0 : scroller.getBoundingClientRect().top);
    }

    // ---------- the timeline bar (change 20) ----------

    /** The bar, for a grid with `timeline`, `more.previous`, `item.key` and at least two stops:
     * {bar, stops, labels, labelsFor, hold, height}. `hold` keeps the thumb on a stop the person
     * chose while the item at the top is the one it scrolled to (a row can begin with an item of
     * the stop before). */
    function timelineOf(block, grid, scope, wrapper) {
        if (picking || !block.timeline || !block.item || block.item.key === undefined) {
            return null;
        }
        const stops = readStops(resolve(block.timeline.stops, scope));
        if (stops.length < 2) {
            return null;
        }
        const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
        const timeline = { stops, labels: [], labelsFor: null, hold: null, height: 0, bar: null };
        timeline.bar = createTimelineBar({
            stops,
            reducedMotion: reduced,
            onSeek: (index, final) => seekStop(block, grid, index, final),
        });
        wrapper.classList.add("has-timeline");
        wrapper.insertBefore(timeline.bar.element, wrapper.firstChild);
        return timeline;
    }

    /** Each loaded item's stop (`timeline.at`), kept until the run changes. */
    function labelsOf(block, grid) {
        const timeline = grid.dom.timeline;
        if (timeline.labelsFor !== grid.items) {
            timeline.labels = grid.items.map((item) => {
                const value = resolve(block.timeline.at, { ...grid.scope, data: item });
                return typeof value === "string" ? value : null;
            });
            timeline.labelsFor = grid.items;
        }
        return timeline.labels;
    }

    /** The heading above `tile` when the tile opens its group, else null. */
    function headingOf(grid, tile) {
        let container = tile;
        while (container.parentElement && container.parentElement !== grid.dom.body) {
            container = container.parentElement;
        }
        const heading = container.previousElementSibling;
        return container.parentElement === grid.dom.body && container.querySelector(".ui-media-tile") === tile
            && heading && heading.classList.contains("ui-media-group") ? heading : null;
    }

    /** The bar asks for a stop: its first item when it is loaded (at once, also during a drag),
     * else, once the person lets go, the page at the stop's cursor, shown from the top. */
    function seekStop(block, grid, index, final) {
        const timeline = grid.dom && grid.dom.timeline;
        if (!timeline || !grid.wrapper || !grid.wrapper.isConnected) {
            return;
        }
        const target = seekTarget(labelsOf(block, grid), timeline.stops, index, paging.origin(block));
        if (target >= 0) {
            if (target >= grid.shown) {
                reveal(block, grid, grid.shown, target + GRID_PAGE);
            }
            const tile = grid.tiles.get(grid.keys[target]);
            if (tile && tile.isConnected) {
                scrollToTop(grid, headingOf(grid, tile) || tile);
                timeline.hold = { index, key: topKey(grid) };
            }
            return;
        }
        if (!final) {
            return;
        }
        timeline.hold = null;
        jumpTo(block, grid, timeline.stops[index].cursor).then((drawn) => {
            if (drawn && grid.dom && grid.dom.timeline === timeline) {
                timeline.hold = { index, key: topKey(grid) };
                timeline.bar.show(index);
            }
        });
    }

    /** The bar's height follows the scroller's; its thumb, the stop of the item at the top. It
     * comes into view unless `quiet`. */
    function updateBar(block, grid, quiet = false) {
        const timeline = grid.dom && grid.dom.timeline;
        if (!timeline || !grid.wrapper || !grid.wrapper.isConnected) {
            return;
        }
        const scroller = scrollerOf(grid.wrapper);
        const page = scroller === document.scrollingElement || scroller === document.documentElement;
        const height = Math.max(0, (page ? window.innerHeight : scroller.clientHeight) - BAR_INSET);
        if (height !== timeline.height) {
            timeline.height = height;
            timeline.bar.setHeight(height);
        }
        const key = topKey(grid);
        if (timeline.hold && timeline.hold.key === key) {
            timeline.bar.show(timeline.hold.index, { quiet });
            return;
        }
        timeline.hold = null;
        const atEnd = !paging.status(block).more && grid.shown >= grid.items.length
            && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
        const at = thumbItem(key === null ? -1 : grid.keys.indexOf(key), grid.items.length, atEnd);
        timeline.bar.show(at < 0 ? -1 : stopIndex(timeline.stops, labelsOf(block, grid)[at]), { quiet });
    }

    /** As the person scrolls, the item at the top of the screen is marked (a few times a
     * second at most), so a refresh comes back to it; the timeline bar follows every frame. */
    function watchTop(block, grid) {
        let waiting = null;
        let frame = null;
        const timeline = grid.dom.timeline;
        const nudge = () => {
            if (timeline && frame === null) {
                frame = requestAnimationFrame(() => {
                    frame = null;
                    updateBar(block, grid);
                });
            }
        };
        const onHover = (event) => {
            if (event.pointerType === "mouse") {
                nudge();
            }
        };
        if (timeline) {
            grid.wrapper.addEventListener("pointermove", onHover, { passive: true });
        }
        const onScroll = (event) => {
            const target = event.target;
            if (target === document || (target && typeof target.contains === "function" && target.contains(grid.wrapper))) {
                nudge();
            }
            if (waiting) {
                return;
            }
            waiting = setTimeout(() => {
                waiting = null;
                const key = topKey(grid);
                if (key !== null) {
                    grid.mark = key;
                    paging.mark(block, key);
                }
            }, 200);
        };
        document.addEventListener("scroll", onScroll, { capture: true, passive: true });
        const unwatch = () => {
            clearTimeout(waiting);
            if (frame !== null) {
                cancelAnimationFrame(frame);
            }
            if (timeline) {
                timeline.bar.destroy();
            }
            document.removeEventListener("scroll", onScroll, { capture: true });
            watchers.delete(unwatch);
        };
        watchers.add(unwatch);
        grid.dom.unwatch = unwatch;
    }

    function render(block, scope) {
        const resolved = Array.isArray(block.items) ? block.items : resolve(block.items, scope);
        const base = Array.isArray(resolved) ? resolved : [];
        const grid = gridState(block);
        grid.scope = scope;
        if (grid.base !== base) {
            adopt(block, grid, base, scope);
        }
        collect(block, grid);
        grid.tiles = new Map();
        pruneSelection(block, grid);
        const items = grid.items;

        // the person's own choice of size, remembered per Satellite and grid (not in the picker,
        // nor for a `full` grid of one column)
        const resizable = !picking && block.size !== "full" && block.layout !== "row";
        if (resizable && grid.size === undefined) {
            grid.size = host.preferences ? host.preferences.get(gridSizeKey(block)) : null;
        }
        const size = resizable ? gridSize(block, grid.size) : (block.size || "medium");
        const wrapper = el("section", `ui-media-grid ui-media-grid-${size} ui-shape-${block.shape || "square"}`);
        if (items.length === 0) {
            const empty = block.empty !== undefined ? resolve(block.empty, scope) : null;
            wrapper.appendChild(el("p", "ui-text ui-text-caption ui-media-grid-empty",
                empty === null || empty === undefined || empty === "" ? "Nothing here." : String(empty)));
            return wrapper;
        }
        grid.resizable = resizable;
        grid.wrapper = wrapper;
        if (block.layout === "row") {
            return shelf(block, grid, wrapper, items);
        }
        if (block.selection && !picking) {
            grid.bar = el("div", "ui-media-selection");
            wrapper.appendChild(grid.bar);
            renderSelectionBar(block, grid);
        } else if (resizable) {
            const row = el("div", "ui-media-selection");
            row.appendChild(sizeControl(block, grid));
            wrapper.appendChild(row);
        }
        wrapper.classList.toggle("is-selecting", grid.selecting);
        // with `more.previous` (change 20) the page before the run arrives as its start comes near
        const before = block.more && block.more.previous !== undefined ? el("div", "ui-media-grid-more is-before") : null;
        const header = before ? el("div", "ui-media-grid-footer is-before") : null;
        if (before) {
            before.setAttribute("aria-hidden", "true");
            header.hidden = true;
            wrapper.append(header, before);
        }
        const body = el("div", "ui-media-grid-body");
        wrapper.appendChild(body);
        // the next tiles (and the next page) arrive as the end of the grid comes near
        const sentinel = el("div", "ui-media-grid-more");
        sentinel.setAttribute("aria-hidden", "true");
        const footer = el("div", "ui-media-grid-footer");
        wrapper.append(sentinel, footer);
        grid.dom?.observer?.disconnect();
        grid.dom?.resizer?.disconnect();
        grid.dom?.unwatch?.();
        const observer = typeof IntersectionObserver === "function"
            ? new IntersectionObserver((entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        if (entry.target === before) {
                            earlier(block, grid);
                        } else {
                            more(block, grid);
                        }
                    }
                }
            }, { rootMargin: "800px 0px" })
            : null;
        grid.dom = { body, groups: { label: undefined, cells: null, count: 0 }, footer, observer, sentinel, header, before };
        if (before) {
            grid.dom.timeline = timelineOf(block, grid, scope, wrapper);
            watchTop(block, grid);
            // drawn again (a refresh) where it was: the thumb goes back to the item at the top
            if (grid.dom.timeline && typeof requestAnimationFrame === "function") {
                requestAnimationFrame(() => updateBar(block, grid, true));
            }
        }
        if (block.shape === "natural") {
            // justified rows (change 20): laid out again when the grid's width changes, nothing
            // before it has one
            grid.dom.runs = [];
            grid.dom.width = 0;
            grid.dom.resizer = typeof ResizeObserver === "function"
                ? new ResizeObserver(() => {
                    const width = body.clientWidth;
                    if (width > 0 && width !== grid.dom?.width) {
                        keepTopTile(wrapper, () => layoutRuns(block, grid, true));
                        if (grid.dom?.timeline) {
                            updateBar(block, grid, true);
                        }
                    }
                })
                : null;
            grid.dom.resizer?.observe(body);
        }
        reveal(block, grid, 0, Math.min(grid.shown, items.length));
        if (observer) {
            observer.observe(sentinel);
            if (before) {
                observer.observe(before);
            }
        } else {
            const button = el("button", "sc-button ui-button", "Show more");
            button.type = "button";
            button.addEventListener("click", () => more(block, grid));
            sentinel.appendChild(button);
        }
        const state = paging.status(block);
        if (state.reload !== undefined) {
            if (!state.jumping) {
                reloadAt(block, grid, state.reload);  // a refresh: back to the page that held the top item
            }
        } else if (state.restoring && !state.loading) {
            loadMore(block, grid);  // a refresh: back to as many pages as were loaded
        }
        return wrapper;
    }

    /** A shelf (`layout: "row"`, 1.2): one row of tiles that scrolls sideways, snapping to a
     * tile, with Previous and Next beside it for a pointer; nothing to page or select. */
    function shelf(block, grid, wrapper, items) {
        wrapper.classList.add("ui-media-shelf");
        grid.dom?.observer?.disconnect();
        grid.dom?.resizer?.disconnect();
        grid.dom?.unwatch?.();
        grid.dom = null;
        const track = el("div", "ui-media-shelf-track");
        // one run of tiles: no groups, no chunks
        const groups = { label: undefined, cells: track, count: Number.NEGATIVE_INFINITY };
        items.forEach((item, index) => appendTile(block, grid, index, track, groups));
        grid.shown = items.length;
        const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
        const step = (direction, name, label) => {
            const button = el("button", `sc-icon-button ui-media-shelf-step ui-media-shelf-${name}`);
            button.type = "button";
            button.setAttribute("aria-label", label);
            button.title = label;
            button.appendChild(glyph(direction < 0 ? "chevron-left" : "chevron-right", 18));
            button.addEventListener("click", () => {
                track.scrollBy({ left: direction * Math.max(1, track.clientWidth * 0.85), behavior: reduced ? "auto" : "smooth" });
            });
            return button;
        };
        const previous = step(-1, "previous", "Previous");
        const next = step(1, "next", "Next");
        const ends = () => {
            previous.disabled = track.scrollLeft <= 1;
            next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 1;
        };
        track.addEventListener("scroll", ends, { passive: true });
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(ends);
        }
        wrapper.append(track, previous, next);
        return wrapper;
    }

    /** Puts tile `index` in the grid, under its group: `old`'s tile for that key when it has
     * one (moved, not drawn again), else a new one. */
    function appendTile(block, grid, index, body, groups, old = null) {
        const item = grid.items[index];
        const itemScope = { ...grid.scope, data: item };
        const formats = (block.item && block.item.format) || {};
        if (block.item.group !== undefined && block.layout !== "row") {
            const raw = resolve(block.item.group, itemScope);
            const label = raw === null || raw === undefined || raw === "" ? "" : formatValue(raw, formats.group);
            if (label !== groups.label || !groups.cells) {
                groups.label = label;
                if (label) {
                    body.appendChild(el("h3", "ui-media-group", label));
                }
                groups.cells = null;
            }
        }
        const runs = grid.dom && grid.dom.runs && body === grid.dom.body ? grid.dom.runs : null;
        if (runs) {
            // a natural grid: a group's tiles become rows once they are all in (layoutRuns)
            if (!groups.cells) {
                groups.cells = el("div", "ui-media-natural");
                body.appendChild(groups.cells);
                runs.push({ node: groups.cells, tiles: [], first: index, dirty: true, laid: null });
            }
        } else if (!groups.cells || groups.count >= CHUNK) {
            // tiles go in chunks, which the browser skips while they are off screen
            groups.cells = el("div", "ui-media-cells");
            groups.count = 0;
            body.appendChild(groups.cells);
        }
        groups.count += 1;

        const key = grid.keys[index];
        let tile = old ? old.get(key) : undefined;
        if (tile) {
            // the same tile, moved (a page put before the run): only its place in the run changed
            tile.setAttribute("aria-label", tile.getAttribute("aria-label").replace(/\d+$/, String(index + 1)));
        } else {
            tile = makeTile(block, grid, index, key, item, itemScope, formats);
        }
        grid.tiles.set(key, tile);
        if (runs) {
            const run = runs[runs.length - 1];
            run.tiles.push({ tile, ratio: clampRatio(block.item.ratio !== undefined ? Number(resolve(block.item.ratio, itemScope)) : null) });
            run.dirty = true;
        } else {
            groups.cells.appendChild(tile);
        }
    }

    /** A tile: its frame, badge, selection mark, quick action and menu, and what a click does. */
    function makeTile(block, grid, index, key, item, itemScope, formats) {
        const kind = mediaKind(block.item.kind !== undefined ? resolve(block.item.kind, itemScope) : "image");
        const title = block.item.title !== undefined ? resolve(block.item.title, itemScope) : null;
        const subtitle = block.item.subtitle !== undefined ? resolve(block.item.subtitle, itemScope) : null;
        const label = title === null || title === undefined || title === "" ? null : String(title);
        // a tile without the viewer runs the grid's action, or the first `open` entry for this item
        const action = picking || block.viewer ? null : tileAction(block, itemScope, (entry) => !host.canRun || host.canRun(entry));
        const opens = Boolean(picking || block.viewer || action || block.selection);

        const tile = el(opens ? "button" : "div", "ui-media-tile");
        if (opens) {
            tile.type = "button";
        }
        tile.dataset.key = key;
        tile.setAttribute("aria-label", [label || (kind === "video" ? "Video" : "Image"), index + 1].join(", "));
        const thumb = frame(source(block.item.image, itemScope), "ui-media-tile-frame", "", tileIcon(block, itemScope, typeof host.icons === "function" ? host.icons() : null) || "image");
        if (kind === "video") {
            const badge = el("span", "ui-media-badge");
            badge.appendChild(glyph("play", 12));
            const seconds = block.item.duration !== undefined ? resolve(block.item.duration, itemScope) : null;
            if (seconds !== null && seconds !== undefined && seconds !== "") {
                badge.appendChild(el("span", null, clock(seconds)));
            }
            thumb.appendChild(badge);
        }
        if (block.selection) {
            const check = el("span", "ui-media-check");
            check.appendChild(glyph("check", 14));
            check.addEventListener("click", (event) => {
                event.stopPropagation();
                toggleSelected(block, grid, key);
            });
            thumb.appendChild(check);
        }
        const quick = picking ? null : quickAction(block, itemScope, (entry) => !host.canRun || host.canRun(entry));
        if (quick) {
            // inside the tile's own button, so a focusable span rather than a nested button
            const button = el("span", `ui-media-quick${quick.style === "primary" ? " is-active" : ""}`);
            const name = String(resolve(quick.label, itemScope) ?? "");
            button.setAttribute("role", "button");
            button.setAttribute("tabindex", "0");
            button.setAttribute("aria-label", name);
            button.title = name;
            button.appendChild(glyph(quick.icon, 14));
            const run = (event) => {
                event.preventDefault();
                event.stopPropagation();
                host.runAction(quick.action, itemScope);
            };
            button.addEventListener("click", run);
            button.addEventListener("keydown", (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    run(event);
                }
            });
            thumb.appendChild(button);
        }
        const menu = picking || !block.menu || !host.openMenu ? null : (at) => host.openMenu(block, item, grid.scope, at);
        if (menu) {
            // a tile's menu (1.2): a More button in its corner, a right-click, or the keyboard's
            // context-menu key - again a focusable span inside the tile's own button
            const more = el("span", "ui-media-quick ui-media-tile-more", "⋯");
            more.setAttribute("role", "button");
            more.setAttribute("tabindex", "0");
            more.setAttribute("aria-haspopup", "menu");
            more.setAttribute("aria-label", label ? `More for ${label}` : "More");
            more.title = "More";
            const show = (event) => {
                event.preventDefault();
                event.stopPropagation();
                menu(more);
            };
            more.addEventListener("click", show);
            more.addEventListener("keydown", (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    show(event);
                }
            });
            thumb.appendChild(more);
            tile.addEventListener("contextmenu", (event) => {
                event.preventDefault();
                menu({ x: event.clientX, y: event.clientY });
            });
            tile.addEventListener("keydown", (event) => {
                if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                    event.preventDefault();
                    menu(more);
                }
            });
        }
        tile.appendChild(thumb);
        if (label || (subtitle !== null && subtitle !== undefined && subtitle !== "")) {
            const caption = el("span", "ui-media-tile-text");
            if (label) {
                caption.appendChild(el("span", "ui-media-tile-title", label));
            }
            if (subtitle !== null && subtitle !== undefined && subtitle !== "") {
                caption.appendChild(el("span", "ui-media-tile-subtitle", formatValue(subtitle, formats.subtitle)));
            }
            tile.appendChild(caption);
        }
        if (grid.selected.has(key)) {
            tile.classList.add("is-selected");
            tile.setAttribute("aria-pressed", "true");
        } else if (block.selection) {
            tile.setAttribute("aria-pressed", "false");
        }
        if (opens) {
            tile.addEventListener("click", (event) => {
                if (picking) {
                    toggleSelected(block, grid, key);
                } else if (block.selection && (grid.selecting || event.shiftKey || event.ctrlKey || event.metaKey)) {
                    toggleSelected(block, grid, key);
                } else if (block.viewer) {
                    openViewer(block, key, tile);
                } else if (action) {
                    host.runAction(action, itemScope);
                } else if (block.selection) {
                    toggleSelected(block, grid, key);
                }
            });
        }
        return tile;
    }

    /** Lays a natural grid's groups out in justified rows (change 20): each row's tiles keep
     * their proportions at one height, a full row's last tile takes what is left of the width,
     * the last row of a group stays at the target height. The tiles put above the page the run
     * began at are laid upward from it, so a page put above leaves the rows below as they were.
     * Rows go in chunks the browser skips off screen. The tiles are moved, not drawn again.
     * `all`: every group laid afresh (a new width, size or page above), else the groups that
     * took new tiles, from their short last row on. */
    function layoutRuns(block, grid, all) {
        const dom = grid.dom;
        if (!dom || !dom.runs) {
            return;
        }
        const size = grid.resizable ? gridSize(block, grid.size) : (block.size || "medium");
        let measure = null;
        const width = dom.body.clientWidth;
        if (width > 0) {
            const gap = parseFloat(getComputedStyle(dom.body).rowGap) || 0;
            const tile = parseFloat(getComputedStyle(grid.wrapper).getPropertyValue("--ui-tile"));
            // the size's tile width, smaller on a narrow screen; the whole width for `full`
            const target = size === "full" || !(tile > 0) ? rowTarget(size, width) : tile;
            measure = { size, width, gap, target };
            grid.measure = measure;
        } else if (grid.measure && grid.measure.size === size) {
            // drawn again off the page (a refresh): laid out as it was last on screen, so the
            // page has its height when it is put back and the scroll position holds
            measure = grid.measure;
        } else {
            return;  // not on screen yet: the ResizeObserver lays it out once it has a width
        }
        const { gap, target } = measure;
        dom.width = measure.width;
        const above = paging.status(block).above || 0;
        for (const run of dom.runs) {
            if (!all && !run.dirty) {
                continue;
            }
            run.dirty = false;
            const ratios = run.tiles.map((entry) => entry.ratio);
            const anchor = runAnchor(run.first, ratios.length, above);
            const laid = run.laid;
            let rows;
            let from = 0;  // the first chunk drawn again
            if (!all && laid && laid.width === measure.width && laid.gap === gap && laid.target === target
                && laid.anchor === anchor) {
                // tiles added after the group's rows: only its short last row is laid again, with
                // them, and only the chunks from that row's are drawn again
                const keep = keptRows(laid.rows, laid.back);
                const at = laid.rows.slice(0, keep).reduce((sum, row) => sum + row.count, 0);
                rows = laid.rows.slice(0, keep).concat(justifyRows(ratios.slice(at), measure.width, gap, target));
                from = Math.floor(keep / ROW_CHUNK);
            } else {
                rows = justifyAround(ratios, anchor, measure.width, gap, target);
            }
            let back = 0;
            for (let sum = 0; sum < anchor; back += 1) {
                sum += rows[back].count;  // the rows laid upward hold the tiles before the anchor
            }
            const chunks = laid && from > 0 ? laid.chunks.slice(0, from) : [];
            let chunk = null;
            let at = rows.slice(0, from * ROW_CHUNK).reduce((sum, row) => sum + row.count, 0);
            for (let index = from * ROW_CHUNK; index < rows.length; index += 1) {
                const row = rows[index];
                if (index % ROW_CHUNK === 0) {
                    chunk = { node: el("div", "ui-media-cells ui-media-lines"), height: 0 };
                    chunks.push(chunk);
                }
                const line = el("div", `ui-media-line${row.full ? " is-full" : ""}`);
                line.style.setProperty("--ui-row", `${row.height}px`);
                for (let n = 0; n < row.count; n += 1) {
                    const entry = run.tiles[at + n];
                    const last = row.full && n === row.count - 1;
                    // the last tile of a full row grows into what rounding left
                    entry.tile.style.width = last ? "" : `${entry.ratio * row.height}px`;
                    line.appendChild(entry.tile);
                }
                at += row.count;
                chunk.node.appendChild(line);
                chunk.height += row.height + (chunk.height ? gap : 0);
            }
            for (const { node, height } of chunks.slice(from)) {
                node.style.containIntrinsicSize = `auto ${Math.ceil(height)}px`;
            }
            if (laid && from > 0) {
                for (const old of laid.chunks.slice(from)) {
                    old.node.remove();
                }
                run.node.append(...chunks.slice(from).map((entry) => entry.node));
            } else {
                run.node.replaceChildren(...chunks.map((entry) => entry.node));
            }
            run.laid = { rows, back, chunks, anchor, width: measure.width, gap, target };
        }
    }

    // ---------- selection ----------

    function toggleSelected(block, grid, key) {
        if (grid.selected.has(key)) {
            grid.selected.delete(key);
            grid.chosen.delete(key);
        } else {
            if (picking && !picking.multiple) {
                // one at a time: choosing another replaces the choice
                for (const other of grid.selected) {
                    const tile = grid.tiles.get(other);
                    tile?.classList.remove("is-selected");
                    tile?.setAttribute("aria-pressed", "false");
                }
                grid.selected.clear();
                grid.chosen.clear();
            }
            grid.selected.add(key);
            grid.chosen.set(key, grid.items[grid.keys.indexOf(key)]);
        }
        grid.selecting = grid.selected.size > 0 || grid.selecting;
        const tile = grid.tiles.get(key);
        if (tile) {
            const selected = grid.selected.has(key);
            tile.classList.toggle("is-selected", selected);
            tile.setAttribute("aria-pressed", String(selected));
        }
        renderSelectionBar(block, grid);
        if (picking) {
            picking.onChange([...grid.chosen.values()]);
        }
    }

    function clearSelection(block, grid) {
        grid.selected.clear();
        grid.chosen.clear();  // or the next selection's action would also act on these items
        grid.selecting = false;
        for (const tile of grid.tiles.values()) {
            tile.classList.remove("is-selected");
            tile.setAttribute("aria-pressed", "false");
        }
        renderSelectionBar(block, grid);
    }

    // ---------- size ----------

    /** Small, medium and large thumbnails, as one pill. */
    function sizeControl(block, grid) {
        const group = el("div", "ui-pill-group ui-media-size");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", "Thumbnail size");
        // the accent slides to the size picked (ui/motion.js), from where this grid last had it
        group.dataset.slide = gridSizeKey(block);
        const current = gridSize(block, grid.size);
        GRID_SIZES.forEach((size, at) => {
            const button = el("button", "ui-pill-segment");
            button.type = "button";
            button.dataset.size = size;
            button.title = `${size[0].toUpperCase()}${size.slice(1)} thumbnails`;
            button.setAttribute("aria-label", button.title);
            button.setAttribute("aria-pressed", String(size === current));
            button.appendChild(glyph("grid", 12 + at * 3));
            button.addEventListener("click", () => setSize(block, grid, size));
            group.appendChild(button);
        });
        return group;
    }

    /** A new size for one grid: only its tiles' width changes (a class), so what is loaded, the
     * selection and paging stay as they are, and the tile at the top of the screen stays there. */
    function setSize(block, grid, size) {
        const wrapper = grid.wrapper;
        if (!wrapper || !GRID_SIZES.includes(size)) {
            return;
        }
        keepTopTile(wrapper, () => {
            for (const name of [...GRID_SIZES, block.size || "medium"]) {
                wrapper.classList.remove(`ui-media-grid-${name}`);
            }
            wrapper.classList.add(`ui-media-grid-${size}`);
            grid.size = size;
            layoutRuns(block, grid, true);  // a natural grid's rows take the new height
        });
        host.preferences?.set(gridSizeKey(block), size);
        for (const group of wrapper.querySelectorAll(".ui-media-size")) {
            let pressed = null;
            for (const button of group.querySelectorAll(".ui-pill-segment")) {
                const on = button.dataset.size === size;
                button.setAttribute("aria-pressed", String(on));
                button.classList.remove("ui-slid");
                pressed = on ? button : pressed;
            }
            if (group.dataset.slide) {
                slideSelection(group, pressed, group.dataset.slide);
            }
        }
    }

    function renderSelectionBar(block, grid) {
        const bar = grid.bar;
        if (!bar) {
            return;
        }
        bar.replaceChildren();
        bar.closest(".ui-media-grid")?.classList.toggle("is-selecting", grid.selecting);
        if (!grid.selecting) {
            if (grid.resizable) {
                bar.appendChild(sizeControl(block, grid));
            }
            const start = el("button", "ui-pill ui-media-select", "Select");
            start.type = "button";
            start.addEventListener("click", () => {
                grid.selecting = true;
                renderSelectionBar(block, grid);
            });
            bar.appendChild(start);
            return;
        }
        bar.classList.add("is-active");
        const count = grid.selected.size;
        const summary = el("span", "ui-media-selection-count", count ? `${count} selected` : "Select items");
        summary.setAttribute("role", "status");
        bar.appendChild(summary);
        const actions = el("div", "ui-media-selection-actions");
        if (grid.resizable) {
            actions.appendChild(sizeControl(block, grid));  // a new size keeps the selection
        }
        if (count < grid.keys.length && (!picking || picking.multiple)) {
            const all = el("button", "ui-pill", "Select all");
            all.type = "button";
            all.title = "Select every item loaded so far";
            all.addEventListener("click", () => selectAll(block, grid));
            actions.appendChild(all);
        }
        // an action can depend on the page (an album only its owner may change)
        const offered = (block.selection.actions || []).filter((item) => host.canRun(item.action)
            && (item.visible === undefined || isVisible(resolve(item.visible, grid.scope))));
        for (const entry of offered) {
            const button = actionButton(entry, grid.scope);
            button.disabled = count === 0;
            button.addEventListener("click", () => runOnSelection(block, grid, entry, button));
            actions.appendChild(button);
        }
        const cancel = el("button", "ui-pill", "Cancel");
        cancel.type = "button";
        cancel.addEventListener("click", () => clearSelection(block, grid));
        actions.appendChild(cancel);
        bar.appendChild(actions);
    }

    /** Every item loaded so far: what a later page brings is not selected for the user. */
    function selectAll(block, grid) {
        grid.keys.forEach((key, at) => {
            grid.selected.add(key);
            grid.chosen.set(key, grid.items[at]);
            const tile = grid.tiles.get(key);
            if (tile) {
                tile.classList.add("is-selected");
                tile.setAttribute("aria-pressed", "true");
            }
        });
        renderSelectionBar(block, grid);
        if (picking) {
            picking.onChange([...grid.chosen.values()]);
        }
    }

    async function runOnSelection(block, grid, entry, button) {
        // everything selected, on whichever loaded page it is - only what is selected now
        const chosen = [...grid.selected].map((key) => grid.chosen.get(key)).filter((item) => item !== undefined);
        const action = entry.action;
        if (!chosen.length || !action) {
            return;
        }
        if (action.navigate || action.play) {
            // nothing to do item by item: it acts on the first one
            host.runAction(action, { ...grid.scope, data: chosen[0] });
            return;
        }
        if (action.secure) {
            // one request and one prompt for the whole selection (it confirms and refreshes itself)
            button.disabled = true;
            const viewer = block.viewer || {};
            const imagesOf = (item) => [block.item.image, viewer.image, viewer.video]
                .map((template) => source(template, { ...grid.scope, data: item }))
                .filter(Boolean);
            const done = await host.runSecure(action, chosen, grid.scope, imagesOf);
            button.disabled = false;
            if (done) {
                clearSelection(block, grid);
            }
            return;
        }
        const first = { ...grid.scope, data: chosen[0], value: chosen.length };
        if (action.confirm && !window.confirm(String(resolve(action.confirm, first)))) {
            return;
        }
        button.disabled = true;
        // each item gets the action on its own; confirm and then apply to the whole selection
        const single = { ...action, confirm: undefined, then: undefined };
        let failed = 0;
        for (const item of chosen) {
            if (!(await host.runAction(single, { ...grid.scope, data: item }, undefined, { quiet: true }))) {
                failed += 1;
            }
        }
        grid.selected.clear();
        grid.chosen.clear();
        grid.selecting = false;
        if (failed) {
            host.setNotice(`${failed} of ${chosen.length} could not be done.`, "error");
        }
        host.afterSelection(action.then);
    }

    function actionButton(entry, scope) {
        const style = entry.style || "secondary";
        const button = el("button", `ui-pill ui-pill-${style}`);
        button.type = "button";
        if (entry.icon) {
            button.appendChild(glyph(entry.icon, 16));
        }
        const label = resolve(entry.label, scope);
        button.appendChild(el("span", null, label === null || label === undefined ? "" : String(label)));
        return button;
    }

    // ---------- the viewer ----------

    function openViewer(block, key, from) {
        closeViewer();
        returnFocus = from || document.activeElement;
        const overlay = el("div", "ui-viewer");
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        overlay.tabIndex = -1;
        overlay.addEventListener("keydown", onViewerKey);
        attachSwipe(overlay);
        document.body.appendChild(overlay);
        document.body.classList.add("ui-viewer-open");
        viewer = { block, key, index: gridState(block).keys.indexOf(key), overlay, stageKey: null, info: false };
        drawViewer();
        overlay.querySelector(".ui-viewer-close")?.focus();
    }

    // a touch screen swipes between items, one finger only; a mouse has the arrows and the
    // keyboard. A swipe that starts on a video is the player's (its seek bar), not the viewer's.
    function attachSwipe(overlay) {
        let start = null;
        overlay.addEventListener("touchstart", (event) => {
            const onVideo = event.target instanceof Element && event.target.closest("video");
            start = event.touches.length === 1 && !onVideo
                ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
        }, { passive: true });
        overlay.addEventListener("touchmove", (event) => {
            if (event.touches.length !== 1) {
                start = null;  // a second finger: a pinch, not a swipe
            }
        }, { passive: true });
        overlay.addEventListener("touchend", (event) => {
            if (!start) {
                return;
            }
            const touch = event.changedTouches[0];
            const delta = swipeStep(touch.clientX - start.x, touch.clientY - start.y);
            start = null;
            if (delta) {
                step(delta);
            }
        }, { passive: true });
        overlay.addEventListener("touchcancel", () => {
            start = null;
        }, { passive: true });
    }

    function closeViewer() {
        if (!viewer) {
            return;
        }
        viewer.overlay.querySelector("video")?.pause();
        viewer.overlay.remove();
        document.body.classList.remove("ui-viewer-open");
        // back to the tile it was showing; the page may have been redrawn since it opened
        const tile = gridState(viewer.block).tiles.get(viewer.key);
        viewer = null;
        if (tile && document.contains(tile)) {
            // the grid moves only when the tile is off screen (the viewer went further)
            tile.focus({ preventScroll: true });
            const box = tile.getBoundingClientRect();
            const view = scrollerOf(tile).getBoundingClientRect();
            if (box.bottom <= Math.max(view.top, 0) || box.top >= Math.min(view.bottom, window.innerHeight)) {
                tile.scrollIntoView({ block: "center" });
            }
        } else if (returnFocus && document.contains(returnFocus)) {
            returnFocus.focus({ preventScroll: true });
        }
        returnFocus = null;
    }

    async function step(delta) {
        if (!viewer) {
            return;
        }
        const grid = gridState(viewer.block);
        let index = viewer.index + delta;
        if (index < 0 && paging.status(viewer.block).previous) {
            // before the first item loaded: the page before first (the viewer stays on its item)
            const block = viewer.block;
            await loadEarlier(block, grid);
            if (!viewer || viewer.block !== block) {
                return;
            }
            index = viewer.index + delta;
        }
        if (index >= grid.items.length && paging.status(viewer.block).more) {
            // past the last item loaded: the next page first, then on
            const block = viewer.block;
            await loadMore(block, grid);
            if (!viewer || viewer.block !== block || index >= grid.items.length) {
                return;
            }
        }
        if (index < 0 || index >= grid.items.length) {
            return;
        }
        viewer.index = index;
        viewer.key = grid.keys[index];
        drawViewer();
    }

    function onViewerKey(event) {
        if (event.target instanceof Element && event.target.closest(".ui-menu")) {
            // a menu opened from the viewer (a video's versions) has the keys while it is open
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            closeViewer();
        } else if (event.key === "ArrowLeft" && event.target.tagName !== "VIDEO") {
            event.preventDefault();
            step(-1);
        } else if (event.key === "ArrowRight" && event.target.tagName !== "VIDEO") {
            event.preventDefault();
            step(1);
        } else if (event.key === "Tab") {
            // focus stays inside the dialog
            const focusable = [...viewer.overlay.querySelectorAll("button:not([disabled]), video")];
            if (!focusable.length) {
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    }

    function iconButton(name, label, className, onClick) {
        const button = el("button", `ui-viewer-button ${className}`);
        button.type = "button";
        button.setAttribute("aria-label", label);
        button.title = label;
        button.appendChild(glyph(name, 20));
        button.addEventListener("click", onClick);
        return button;
    }

    // ---- a video's lighter versions (change 21, versions.js) ----

    /** The versions the viewer offers for this item: its list, or null when it declares none,
     * the item is no video, or its list is empty (no control then, and the original plays). */
    function versionsOf(spec, kind, scope) {
        if (kind !== "video" || !spec.versions || spec.video === undefined) {
            return null;
        }
        const list = resolve(spec.versions.items, scope);
        return Array.isArray(list) && list.length ? list : null;
    }

    /** The address of a version (its name), or of the original (null). */
    function videoSource(spec, scope, name) {
        return name === null ? source(spec.video, scope) : source(spec.versions.video, { ...scope, value: name });
    }

    /** Plays another source in the viewer's player, from where the current one was. */
    function switchVideo(spec, scope, name) {
        const video = viewer?.overlay.querySelector("video");
        const address = videoSource(spec, scope, name);
        if (!video || !address) {
            return false;
        }
        const at = video.currentTime;
        const playing = !video.paused && !video.ended;
        viewer.playing = name;
        video.addEventListener("loadedmetadata", () => {
            if (at > 0 && Number.isFinite(video.duration) && at < video.duration) {
                video.currentTime = at;
            }
            if (playing) {
                video.play().catch(() => {});
            }
        }, { once: true });
        // the poster shows again until the new source can play
        video.src = address;
        video.load();
        return true;
    }

    /** The pill that reads what plays and opens the choice, or null without versions. */
    function versionControl(spec, scope, versions) {
        if (!versions) {
            return null;
        }
        const stored = host.preferences ? host.preferences.get(VERSION_CHOICE_KEY) : null;
        const picked = pickVersion(stored, versions, isMetered());
        // after a source failed, the pill reads what plays in its place
        const entry = versions.find((candidate) => candidate && candidate.name === viewer.playing);
        const label = viewer.playing === picked.play ? picked.label
            : viewer.playing === null ? "Original" : String((entry && entry.label) || viewer.playing);
        const button = el("button", "ui-viewer-version", label);
        button.type = "button";
        button.setAttribute("aria-haspopup", "menu");
        button.setAttribute("aria-label", `Quality: ${label}`);
        button.title = "Video quality";
        button.addEventListener("click", () => {
            openMenu(versionEntries(stored, versions).map((choice) => ({
                label: choice.note ? `${choice.label} · ${choice.note}` : choice.label,
                glyph: choice.selected ? glyph("check", 16) : null,
                selected: choice.selected,
                disabled: choice.disabled,
                run: () => {
                    if (!viewer) {
                        return;
                    }
                    host.preferences?.set(VERSION_CHOICE_KEY, choice.value);
                    viewer.tried = [];
                    const next = pickVersion(choice.value, versions, isMetered()).play;
                    if (next !== viewer.playing) {
                        switchVideo(spec, scope, next);
                    }
                    drawViewer();
                    viewer.overlay.querySelector(".ui-viewer-version")?.focus();
                },
            })), button, { back: button, label: "Video quality" });
        });
        return button;
    }

    /** (Re)draws the open viewer from its grid's current items: the stage only when the item
     * shown changes, so a refresh never restarts a playing video. */
    function drawViewer() {
        if (!viewer) {
            return;
        }
        const { block, overlay } = viewer;
        const grid = gridState(block);
        const item = grid.items[viewer.index];
        if (!item) {
            closeViewer();
            return;
        }
        const scope = { ...grid.scope, data: item };
        const spec = block.viewer || {};
        const kind = mediaKind(block.item.kind !== undefined ? resolve(block.item.kind, scope) : "image");
        const title = spec.title !== undefined ? resolve(spec.title, scope) : null;
        const subtitle = spec.subtitle !== undefined ? resolve(spec.subtitle, scope) : null;
        const versions = versionsOf(spec, kind, scope);
        overlay.setAttribute("aria-label", title === null || title === undefined || title === "" ? "Viewer" : String(title));

        let stage = overlay.querySelector(".ui-viewer-stage");
        if (!stage || viewer.stageKey !== viewer.key) {
            overlay.querySelector("video")?.pause();
            overlay.replaceChildren();
            stage = el("div", "ui-viewer-stage");
            const poster = source(block.item.image, scope);
            if (kind === "video" && source(spec.video, scope)) {
                const video = el("video", "ui-viewer-video");
                video.controls = true;
                video.playsInline = true;
                video.preload = "metadata";
                if (poster) {
                    video.poster = poster;
                }
                // what the person chose on this device, for the connection they are on (change 21)
                const stored = versions && host.preferences ? host.preferences.get(VERSION_CHOICE_KEY) : null;
                viewer.playing = versions ? pickVersion(stored, versions, isMetered()).play : null;
                viewer.tried = [];
                video.src = videoSource(spec, scope, viewer.playing) || source(spec.video, scope);
                const shown = viewer.key;
                video.addEventListener("error", () => {
                    if (!viewer || viewer.key !== shown) {
                        return;
                    }
                    // a source that fails gives way once to the other kind: a version that is
                    // gone to the original, an original this browser can't play to a version
                    const failed = viewer.playing;
                    const next = afterError(failed, versions || [], viewer.tried);
                    viewer.tried.push(failed === null ? "original" : failed);
                    if (next !== null && switchVideo(spec, scope, next === "original" ? null : next)) {
                        drawViewer();
                        return;
                    }
                    stage.replaceChildren(el("p", "ui-viewer-missing", "This video can't be played here."));
                });
                stage.appendChild(video);
            } else {
                const full = source(spec.image !== undefined ? spec.image : block.item.image, scope);
                const holder = frame(full, "ui-viewer-frame", title === null || title === undefined ? "" : String(title));
                holder.querySelector("img")?.removeAttribute("loading");
                stage.appendChild(holder);
                if (kind === "video") {
                    stage.appendChild(el("p", "ui-viewer-missing", "This video can't be played here."));
                }
            }
            overlay.appendChild(stage);
            overlay.appendChild(el("div", "ui-viewer-chrome"));
            viewer.stageKey = viewer.key;
            preloadNeighbours(block, grid);
        }

        const chrome = overlay.querySelector(".ui-viewer-chrome");
        chrome.replaceChildren();
        const top = el("div", "ui-viewer-top");
        top.appendChild(iconButton("x", "Close", "ui-viewer-close", closeViewer));
        const heading = el("div", "ui-viewer-heading");
        if (title !== null && title !== undefined && title !== "") {
            heading.appendChild(el("p", "ui-viewer-title", String(title)));
        }
        const position = `${viewer.index + 1} of ${grid.items.length}${paging.status(viewer.block).more ? "+" : ""}`;
        heading.appendChild(el("p", "ui-viewer-subtitle",
            subtitle !== null && subtitle !== undefined && subtitle !== ""
                ? `${subtitle} · ${position}` : position));
        top.appendChild(heading);
        const quality = overlay.querySelector("video") ? versionControl(spec, scope, versions) : null;
        if (quality) {
            top.appendChild(quality);
        }
        if ((spec.fields || []).length) {
            const info = iconButton("info", viewer.info ? "Hide details" : "Show details", "ui-viewer-info-toggle", () => {
                viewer.info = !viewer.info;
                drawViewer();
            });
            info.setAttribute("aria-pressed", String(viewer.info));
            top.appendChild(info);
        }
        chrome.appendChild(top);

        const previous = iconButton("chevron-left", "Previous", "ui-viewer-previous", () => step(-1));
        previous.disabled = viewer.index === 0 && !paging.status(viewer.block).previous;
        const next = iconButton("chevron-right", "Next", "ui-viewer-next", () => step(1));
        next.disabled = viewer.index >= grid.items.length - 1 && !paging.status(viewer.block).more;
        chrome.append(previous, next);

        if (viewer.info) {
            const panel = el("dl", "ui-viewer-details");
            for (const field of spec.fields || []) {
                const value = resolve(field.value, scope);
                if (value === null || value === undefined || value === "") {
                    continue;
                }
                panel.appendChild(el("dt", null, field.label));
                const text = formatValue(value, field.format, field.unit !== undefined ? resolve(field.unit, scope) : undefined);
                const address = field.href !== undefined ? resolveLink(field.href, scope) : null;
                const detail = el("dd");
                if (field.action !== undefined && host.canRun(field.action)) {
                    // change 18: the value shows its path's folder, in whichever Satellite browses files
                    const link = el("button", "ui-viewer-link", text);
                    link.type = "button";
                    link.title = "Show it in its folder";
                    link.addEventListener("click", async () => {
                        link.disabled = true;
                        if (await host.runAction(field.action, scope)) {
                            closeViewer();
                        } else {
                            link.disabled = false;
                        }
                    });
                    detail.appendChild(link);
                } else if (address) {
                    // a field's link (change 15): the address opens in a new tab, telling it nothing
                    const link = el("a", "ui-viewer-link", text);
                    link.href = address;
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    detail.appendChild(link);
                } else {
                    detail.textContent = text;
                }
                panel.appendChild(detail);
            }
            chrome.appendChild(panel);
        }

        const actions = (spec.actions || []).filter((entry) => host.canRun(entry.action)
            && (entry.visible === undefined || isVisible(resolve(entry.visible, scope))));
        if (actions.length) {
            const bar = el("div", "ui-viewer-actions");
            for (const entry of actions) {
                const button = actionButton(entry, scope);
                button.addEventListener("click", async () => {
                    button.disabled = true;
                    await host.runAction(entry.action, scope);
                    button.disabled = false;
                });
                bar.appendChild(button);
            }
            chrome.appendChild(bar);
        }
    }

    function preloadNeighbours(block, grid) {
        const spec = block.viewer || {};
        for (const index of [viewer.index - 1, viewer.index + 1]) {
            const item = grid.items[index];
            if (!item) {
                continue;
            }
            const scope = { ...grid.scope, data: item };
            if (mediaKind(block.item.kind !== undefined ? resolve(block.item.kind, scope) : "image") === "image") {
                const url = source(spec.image !== undefined ? spec.image : block.item.image, scope);
                if (url) {
                    const image = new Image();
                    image.decoding = "async";
                    image.src = url;
                }
            }
        }
    }

    /** After the page re-rendered: the open viewer follows its item, or the next one when
     * it's gone (deleted from the viewer), and closes when nothing is left. */
    function afterRender() {
        if (!viewer) {
            return;
        }
        const grid = gridState(viewer.block);
        const index = grid.keys.indexOf(viewer.key);
        if (index >= 0) {
            viewer.index = index;
        } else if (viewer.block.more && paging.status(viewer.block).restoring) {
            return;  // a refresh is loading back the pages it had: the item may be on one of them
        } else if (grid.items.length) {
            viewer.index = Math.min(viewer.index, grid.items.length - 1);
            viewer.key = grid.keys[viewer.index];
        } else {
            closeViewer();
            return;
        }
        drawViewer();
    }

    /** Opens the shared viewer on `items` of another block (a map's marker): the block's
     * `item` and `viewer` say what to show, as for a grid. */
    function view(block, items, scope, key) {
        const grid = gridState(block);
        grid.items = items;
        grid.scope = scope;
        grid.keys = items.map((item, index) => itemKey(block, item, index, scope));
        openViewer(block, key, document.activeElement);
    }

    /** Fresh items for a block the viewer may be showing (after a refresh). */
    function update(block, items, scope) {
        const grid = grids.get(block);
        if (grid) {
            grid.items = items;
            grid.scope = scope;
            grid.keys = items.map((item, index) => itemKey(block, item, index, scope));
        }
    }

    function reset() {
        closeViewer();
        for (const unwatch of [...watchers]) {
            unwatch();
        }
        grids = new WeakMap();
    }

    return { render, afterRender, view, update, reset, dispose: reset };
}
