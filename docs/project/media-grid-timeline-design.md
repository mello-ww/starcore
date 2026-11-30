# Design: natural-shape media grid and its timeline bar

Status: **implemented** (2026-11-30), on both clients, after the owner's approval the same day;
the plan was `docs/project/media-grid-timeline-plan.md`. What is left is in
`docs/project/remaining-work.md` ("Justified rows and the date bar").
Contract change 20 of UI contract 1.2 (`docs/reference/ui-contract.md`).

## Intent

The Photos library should read like the photo apps people know: rows of pictures that keep
their own proportions instead of a wall of identical squares, and a bar on the right edge that
names the month on screen and takes the person straight to another month. Today the grid crops
every picture to a square, and the only way to reach photos from years ago is to scroll through
everything since.

Both are for the owner's own library, on Mission Control and on the Android app, with the
same behaviour on each (parity).

## Goals

- A media-grid can draw **justified rows**: every tile keeps its picture's proportions, every
  row fills the width, rows are about the same height.
- A media-grid can show a **timeline bar**: a vertical bar on the right edge with one stop per
  month that has photos, each stop taking the same space. It shows the month at the top of the
  screen, and dragging it (or tapping it) goes to the chosen month, or to the nearest one.
- Reaching a month far away costs one request, not every page in between.
- After a jump, scrolling up continues into the newer photos, and scrolling down into the
  older ones, with no visible seam.
- Photos uses both for its Library, and justified rows for an album and for search results.

## Non-goals

- Tiles that span several rows or columns (a mosaic of big and small tiles).
- Placeholders for every item of the collection before it is loaded (see "Approaches", B).
- A bar whose stops are sized by how many photos a month holds, or a thumb that moves smoothly
  inside a month.
- Justified rows in a shelf (`layout: row`), in the media picker, or in the Albums page (album
  covers stay square).
- Any change to the viewer's own layout.

## Anti-goals

- A picture is never distorted. A tile whose proportions are unknown or extreme crops its
  picture (cover), as a square tile does today.
- The scroll position never jumps by itself: not when a page arrives above the screen, not
  after a refresh.
- No shared code names a Satellite; nothing here is a Photos screen. Any Satellite's
  media-grid can use both features.
- The grid never loads a whole collection to reach one point of it.

## Constraints

- UI contract 1.2 is not released: the change only adds to it. It updates
  `contracts/ui/vocabulary.json`, the three validators (`engine/starcore/ui_contract.py`,
  `mission_control/ui/contract.js`, `mobile/src/satellites/ui/contract.ts`), both renderers,
  the shared fixtures and `docs/reference/ui-contract.md` together.
- The provider owns its cursors; a client only passes them back.
- Android draws a page's main grid as one virtualized `FlatList` of rows with exact
  `getItemLayout` (`VirtualMediaGrid`); the web draws chunks of 60 tiles the browser skips off
  screen. Both keep one flat, contiguous list of loaded items, which the viewer, the selection
  and the offline copy index into.
- Layout uses the shared mechanisms: on Android the bar ends above the floating player through
  `FloatingPlayerInset`, never a per-screen offset.
- Visual identity: near-black surfaces, pill shapes, the accent for the active state, restrained
  motion that respects reduced-motion settings.

## Approaches

**A. Sliding window, one stop per month (chosen).** The grid keeps what it has today: one
contiguous run of loaded items. Three things are added: a page can be loaded *before* the run
(a `previous` cursor beside `next`), the provider lists the collection's stops with the cursor
that starts each, and a jump replaces the run with the page at a stop. The bar gives each stop
the same space, so it needs no counts. Cost: while dragging over months that are not loaded,
only the bar's label moves; the grid follows on release.

**B. Full skeleton.** The provider sends the proportions of every item up front; the client
lays out the whole collection as placeholders and fills them as pages arrive, so dragging shows
the real layout streaming by. It needs a sparse item model in both grids (viewer, selection,
offline copy and refresh all index a flat list today), a payload that grows with the library
on every refresh, and exact scroll bookkeeping while heights are corrected. Much more to
rewrite, for the one gain of seeing placeholders during a drag.

**C. Sequential only.** Keep loading 120 at a time and let the bar scroll through what is
loaded, loading everything in between on a far jump. No model change, but a jump to 2019 in a
large library downloads the whole library.

The owner chose A, with the bar's stops at equal spacing (their own proposal): it gives the
jump to a month for the least change, and B can still replace it later because the contract's
additions (`ratio`, `timeline`, `previous`) are what B would need too.

## The contract (change 20)

All additions are optional keys of `media-grid`; a document that uses none is unchanged.

```json
{"type": "media-grid", "id": "library", "items": "$.items", "size": "medium", "shape": "natural",
 "item": {"image": "thumbnails/{$.id}", "key": "$.id", "ratio": "$.ratio", "group": "$.group"},
 "more": {"route": "items?limit=120&cursor={$value}", "cursor": "$.next", "previous": "$.previous"},
 "timeline": {"stops": "$.timeline", "at": "$.stop"}}
```

### `shape: "natural"` and `item.ratio`

- `natural` is a media-grid shape only (not an `image`'s or a media-list's), and not with
  `layout: row`.
- `item.ratio` binds a number: the picture's width divided by its height, as displayed. Absent,
  not a number or not positive: 1. The client clamps it to 0.5 - 2.4; a picture outside that
  range is cropped (cover) in its tile.
- `size` keeps its meaning. The width a tile aims for becomes the **height a row aims for**
  (`H`), so the person's own size (the pinch on Android, the small / medium / large pill on the
  web) works unchanged: on Android `H` is the tile width the chosen column count gives.
  With `size: full`, every item is its own row at its ratio.
- **Rows.** Within one group (items between two headings), with `W` the grid's width and `g`
  the gap, the height of a row holding items of ratios `r1..rn` is
  `h = (W - g * (n - 1)) / (r1 + ... + rn)`. Items are added to a row while `h > H`. When adding
  an item brings `h` to `H` or below, the row closes either with that item or without it,
  whichever leaves `h` closer to `H` (by the ratio of the two, so 2x too tall is as far as 2x
  too short); a row never closes empty. The group's last row, when it does not reach the
  width, is drawn at `H`, left-aligned, never stretched. Tile widths are `h * r`, the last
  tile of a full row taking the rounding remainder.
- **Rows above a jump.** A run that began at a page other than the first (a jump) lays a
  group's items put above that page upward from it: their rows are those of their reversed
  order, drawn reversed, so the group's short row is at their top. A page put above then never
  moves a row already laid, and a page added below changes only the group's short last row
  (decided in the final review: laid forward, a page put above re-flowed every row below it on
  screen).
- Both clients compute rows with the same pure function, checked against one shared fixture
  (`contracts/ui/fixtures/`), so a width, a gap, a target and a list of ratios give the same
  rows on the web and on Android.
- Everything else of a tile is as today: `title` and `subtitle` under it, the play badge and
  duration, `quick`, `menu`, selection marks, the placeholder and glyph while loading.

### `more.previous`

- A binding, read like `cursor`, on the page data and on every page answer: the provider's
  cursor for the page **before** this one, null when this is the collection's first page.
  Passed to `more.route` as `$value`, it answers that page (same shape, items in the
  collection's order), with its own `previous` and `next`.
- When the grid's first loaded item comes near the top of the screen and a `previous` cursor is
  known, the client loads that page and puts it before the run. What is on screen does not
  move. One page at a time in each direction; a page that arrives after the page data changed is
  dropped; an item is never shown twice (by `item.key`); "Loading" and "Try again" as for
  `next`.
- The viewer moves into the previous page before the first loaded item, as it already moves
  into the next page past the last.
- A grid without `previous` behaves as today.

### `timeline`

- Needs `more` with `previous`, and `item.key`.
- `stops` binds a list in the page data, in the collection's order, of
  `{label, cursor, mark}`:
  - `label` (text): what the bar's bubble shows ("November 2019");
  - `cursor`: what `more.route` takes as `$value` to answer the page that **starts** at this
    stop's first item; null for a stop the page data itself starts at;
  - `mark` (text, optional): consecutive stops with the same mark form one stretch of the bar,
    named once beside it ("2019").
- `at` binds, on each item, the `label` of the stop the item belongs to. It is how the client
  knows which stop is on screen; no counts are involved.
- At most 600 stops (50 years of months); the validators' limit is `timeline_stops`.
- **The bar.** It is shown when the grid is the page's main content and there are at least two
  stops. It sits on the right edge, over the grid's own height.
  - Every stop takes the same share of the bar's height.
  - While the person scrolls, the thumb sits at the stop of the item at the top of the screen.
    The bar appears on scroll (and on hover or focus on the web) and fades about 1.5 s later;
    with reduced motion it appears and leaves without a fade.
  - Dragging the thumb, or pressing anywhere on the bar, shows a bubble beside it with the
    label of the stop under the finger, and the marks along the bar (a mark too close to the
    one above it, under about 28 px, is left out).
  - **Going to a stop.** If the stop's first item is loaded, the grid scrolls to it, live
    during a drag. (It is known to be loaded when an item of that stop follows a loaded item
    of another stop, or opens a run that began at that stop or at the collection's start.) Otherwise nothing moves until the person lets go (or holds still for
    250 ms): the client then replaces what the grid holds with the page at that stop's cursor
    and shows it from the top. A null cursor is the page data itself. Scrolling up from there
    loads the previous pages, down the next ones.
  - A position between two stops goes to the nearer one, so every point of the bar leads
    somewhere.
  - Accessible as a slider: on the web `role="slider"` with the label as its value text,
    Up / Down one stop, Page Up / Page Down one mark, Home / End; on Android an adjustable
    element with increment and decrement.
  - The platform's own scroll indicator is hidden on a grid that shows the bar (Android); the
    web keeps the browser's scrollbar.
- **With a selection.** A jump keeps the selection: selected items are remembered with their
  data, as they already are across pages. "Select all" stays "every item loaded so far".
- **After a refresh** of the same collection (an action's `then: refresh`), the grid shows the
  same item at the top of the screen: it reloads from the cursor of the page that held it,
  then as many pages after it as were loaded below. If that item is gone, the next one.
- **Offline** (a page with `offline`): the copy keeps the stops with the page data and the
  pages of the run, as today. A jump to a page that is not kept fails with the usual error and
  "Try again".

### Vocabulary

`media_grid_shapes` (`image_shapes` plus `natural`), `ratio` in `media_grid_item_keys`,
`media-grid.timeline` in the block's optional keys, the since-1.2 keys `media-grid.shape.natural`,
`media-grid.item.ratio`, `media-grid.more.previous` and `media-grid.timeline`, the limit
`timeline_stops`, and a paragraph of the 1.2 note. Both `documents.json` fixtures (accepted and
refused) gain cases: `natural` with `layout: row`, `timeline` without `previous`, without
`item.key`, a `timeline` that is not `{stops, at}`.

## Photos

- **`ratio`** on every item (`gallery.item`): width / height, swapped when the photo's EXIF
  orientation is 5 to 8 (the header's size is the stored one); a video's size already is its
  display size (`size_probe`, see `docs/satellites/photo.md`). Null when a size is unknown.
- **`previous`** on every paged answer (`page`, `page_in_order`): a cursor that carries its
  direction, so the same `cursor` parameter answers the page before a position. The existing
  `next` cursors stay valid.
- **`timeline`** in the Library's answer, for each grouping:
  - Month and All: one stop per month that has photos, newest first, `label` the month,
    `mark` the year, `cursor` the keyset position just before the month's first photo (null
    for the first stop). All has no headings but the same stops.
  - Camera: one stop per camera, in the list's order, with position cursors and no mark.
  It is computed from the library held in memory, as the page itself is.
  Each item of the Library's answer carries `stop`, the label of its stop in the grouping
  asked for.
- **`ui.json`**: the Library grid takes `shape: "natural"`, `item.ratio`, `more.previous` and
  `timeline` (`{"stops": "$.timeline", "at": "$.stop"}`). The album grid and the search results take
  `shape: "natural"` and `item.ratio`. The recycle bin, the Albums page and the picker are
  unchanged.

## Left to the builder

- How each client draws the rows (the web may set tile sizes from the shared function or
  inline; Android extends its `Row` model and `getItemLayout`), and how the row function is
  recomputed on a width change.
- Keeping the screen still when a page is put before the run: scroll anchoring or an explicit
  correction on the web, `maintainVisibleContentPosition` or an offset correction with the
  known row layout on Android (React Native 0.73). A short spike on the emulator is worth it
  before building on either.
- The bar's exact sizes, taken from the tokens, and where the bubble sits; the gesture
  handling on Android (it must not steal the grid's own vertical scroll outside the bar's
  touch area, about 32 dp wide).
- How a photo imported before EXIF orientation was read gets its `ratio`: its `metadata` has
  no orientation, so its ratio is the stored one and a few old upright photos may be cropped
  until re-read. Whether to re-read them once at load, as `size_probe` does for videos.
- The order of work, in `docs/project/remaining-work.md` once the plan is written: contract
  and validators; Photos' routes; rows on the web; rows on Android; `previous` and the bar on
  the web; the same on Android; `ui.json`, docs, a run on the emulator.

## Checks

Engine and Satellites, the web contract tests, the Android tests, typecheck and lint, and a
release build for the emulator run (`CLAUDE.md`, "Checks"). The emulator run uses a demo
library spread over several years, with upright and landscape photos and videos.
