# Natural-shape media grid and timeline bar: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a media-grid can draw justified rows from each item's proportions and show a
timeline bar that jumps to a month, on Mission Control and the Android app, and Photos uses both.

**Architecture:** contract change 20 adds four optional keys to `media-grid` (`shape: natural`,
`item.ratio`, `more.previous`, `timeline`). The grid keeps one contiguous run of loaded items;
it learns to load the page before the run and to replace the run with the page at a stop's
cursor. Row layout and the bar's arithmetic are pure functions, written once per client and
pinned by shared fixtures.

**Tech stack:** Python (Engine, `unittest`), plain ES modules (Mission Control, `node --test`),
React Native 0.73 / TypeScript (Android, Jest).

**Spec:** [`media-grid-timeline-design.md`](media-grid-timeline-design.md). Read it first; this
plan does not repeat its reasons.

## Global constraints

- Shared code and its comments (the Engine, `mission_control/ui/`, `mobile/src/`, CSS, Kotlin)
  name no Satellite. Tests, fixtures and docs may.
- Every addition is optional: a document that uses none of the four keys renders as today.
- A picture is never distorted: a tile draws its image with cover.
- The scroll position never moves by itself.
- Ratios are clamped to 0.5 - 2.4; absent, not a number or not positive is 1.
- At most 600 stops; a bar needs at least 2.
- The bar's marks are at least 28 px apart; a jump waits for release or 250 ms without movement;
  the bar fades about 1.5 s after the last scroll; its touch area is about 32 dp wide.
- Reduced motion: no fade, no animated scroll.
- Visual tokens only from `mission_control/tokens.css` and `mobile/src/theme/tokens.ts`.
- Files are stored with LF; check `git diff --stat` before each commit. One commit per task,
  only the task's files, never a push. `.LINUX-SETUP.md.kate-swp` and
  `docs/project/phase-2-audit.md` are someone else's: never add them.
- Local runs use an isolated demo engine and test account, and `adb -s emulator-5554`; the
  production server is never touched.
- Model and effort: Opus 5.5 at xhigh for every task; task 10's docs can be Sonnet 5.5 at medium.

## Review focus

What the spec implies and a person will meet. Each has its test in the task named.

1. **The grid's width is 0 or changes** (first layout, rotation, a pinch, a resized window)
   while pages are loading: rows are recomputed, nothing throws, the top item stays. Task 2
   (`width <= 0`), tasks 4 and 5.
2. **A page before the run brings nothing new** (a provider whose pages overlap, or the same
   `previous` cursor again): loading before the run stops instead of looping. Tasks 6 and 7.
3. **A jump while another page is on its way, or two jumps in a row:** only the last jump's
   page is shown; the others are dropped. Tasks 6 and 7.
4. **Month labels that are not in one piece** (two photos around midnight on the last day of a
   month, in different time zones): one stop per label, at its first occurrence; an item whose
   `at` matches no stop leaves the thumb where it is. Tasks 2 and 3.
5. **The item at the top of the screen is deleted by the action that refreshes** while the run
   starts in the middle of the collection: the grid shows the next item, not the collection's
   start. Tasks 6 and 7.

---

## File structure

| File | Responsibility |
| --- | --- |
| `contracts/ui/vocabulary.json` | the new words and limits |
| `contracts/ui/fixtures/documents.json` | documents accepted and refused |
| `contracts/ui/fixtures/justified.json` (new) | widths and ratios, and the rows both clients must give |
| `contracts/ui/fixtures/timeline.json` (new) | stops, and what the bar's functions must answer |
| `engine/starcore/ui_contract.py` | validation of the four keys |
| `mission_control/ui/justified.js` (new), `mobile/src/satellites/ui/justified.ts` (new) | `clampRatio`, `justifyRows` |
| `mission_control/ui/timeline.js` (new), `mobile/src/satellites/ui/timeline.ts` (new) | the bar's pure functions; on the web also the bar's element |
| `mobile/src/satellites/ui/TimelineBar.tsx` (new) | the bar's component |
| `mission_control/ui/listpaging.js` | the run: pages before, a jump, the refresh anchor |
| `mobile/src/satellites/ui/gridRun.ts` (new) | the run, as pure functions |
| `mission_control/ui/gallery.js`, `ui.css` | natural rows, the page before, the bar, on the web |
| `mobile/src/satellites/ui/MediaGrid.tsx` | the same on Android |
| `satellites/native/photo/gallery.py`, `ui.json` | `ratio`, `previous`, `timeline`, `stop` |

---

### Task 1: the contract (vocabulary, Engine validator, fixtures, reference)

**Files:**
- Modify: `contracts/ui/vocabulary.json`, `contracts/ui/fixtures/documents.json`,
  `engine/starcore/ui_contract.py` (`check_media_grid`, `check_more`, the constants near line 85),
  `mission_control/ui/contract.js`, `mobile/src/satellites/ui/contract.ts`,
  `docs/reference/ui-contract.md`
- Test: `engine/tests/test_ui_contract.py`, `contracts/ui/tests/web.test.mjs`,
  `mobile/__tests__/uiContract.test.ts`

**Interfaces:**
- Produces, in `vocabulary.json`: `media_grid_shapes: ["square", "round", "wide", "natural"]`;
  `"ratio"` in `media_grid_item_keys`; `"timeline"` in `blocks["media-grid"].optional`;
  `media_grid_ratio: [0.5, 2.4]`; `limits.timeline_stops: 600`; the since-1.2 keys
  `media-grid.shape.natural`, `media-grid.item.ratio`, `media-grid.more.previous`,
  `media-grid.timeline`; one paragraph appended to the 1.2 `_note`, written from the spec's
  "The contract" section.
- Produces, in both client contract modules: `export const TIMELINE_STOPS = 600` and
  `export const RATIO_RANGE = [0.5, 2.4]`.
- Produces, in `ui_contract.py`: `MEDIA_GRID_SHAPES`; `check_more(self, where, more, previous=False)`;
  `check_timeline(self, where, block)`.

- [ ] **Step 1: add the fixture cases** to `documents.json`.

  `valid`, name `media-grid-natural-timeline`: a 1.2 document whose page has the block of the
  spec's example (with `"viewer": {}`).

  `invalid` (no `client` flag: the Engine refuses them), each with the `error` text its message
  must contain:

  | name | what is wrong | `error` |
  | --- | --- | --- |
  | `natural-shelf` | `shape: natural` with `layout: row` | `a shelf (layout row) has no natural shape` |
  | `natural-image` | an `image` block with `shape: natural` | `must be one of` |
  | `natural-media-list` | a `media-list` with `shape: natural` | `must be one of` |
  | `list-more-previous` | a `list` whose `more` has `previous` | `previous` |
  | `timeline-not-an-object` | `"timeline": "$.timeline"` | `must be {stops, at}` |
  | `timeline-unknown-key` | `timeline` with `count` | `count` |
  | `timeline-without-previous` | `timeline` on a grid whose `more` has no `previous` | `a timeline needs more.previous` |
  | `timeline-without-more` | `timeline` on a grid without `more` | `a timeline needs more.previous` |
  | `timeline-without-key` | `timeline` on a grid without `item.key` | `a timeline needs item.key` |

- [ ] **Step 2: run** `cd engine && .venv/Scripts/python -m unittest tests.test_ui_contract`
  (with `PYTHONPATH=..` when run alone). Expected: the valid case fails with an unknown key,
  the invalid ones fail because nothing refuses them.

- [ ] **Step 3: vocabulary and validator.** `check_media_grid` checks `shape` against
  `MEDIA_GRID_SHAPES`, refuses `natural` with `layout: row`, passes `previous=True` to
  `check_more`, and calls `check_timeline` when the key is present. `check_more` accepts
  `previous` (a binding, checked like `cursor`) only when `previous=True`. `check_timeline`:
  an object with exactly `stops` and `at`, both bindings (`check_binding`); the block's `more`
  must be an object holding `previous`; `item` must hold `key`. `item.ratio` is checked like
  the other item bindings.

- [ ] **Step 4: client constants and their tests.** In `web.test.mjs` and `uiContract.test.ts`:

  ```js
  assert.equal(contract.TIMELINE_STOPS, vocabulary.limits.timeline_stops);
  assert.deepEqual(contract.RATIO_RANGE, vocabulary.media_grid_ratio);
  ```

- [ ] **Step 5: the reference.** In `docs/reference/ui-contract.md`: the `media-grid` row of the
  blocks table gains `timeline`; under "Media gallery: media-grid", `shape` gains `natural`
  and three bullets are added (**Natural rows**, **The page before** under Paging, **Timeline
  bar**), written from the spec's "The contract" section, marked "change 20".

- [ ] **Step 6: run** the Engine suite, `node --test contracts/ui/tests/web.test.mjs` and
  `cd mobile && npx jest uiContract`. Expected: all pass.

- [ ] **Step 7: commit** (`contract: media-grid natural shape, the page before and a timeline (change 20) - ...`).

---

### Task 2: the pure functions and their shared fixtures

**Files:**
- Create: `contracts/ui/fixtures/justified.json`, `contracts/ui/fixtures/timeline.json`,
  `mission_control/ui/justified.js`, `mission_control/ui/timeline.js`,
  `mobile/src/satellites/ui/justified.ts`, `mobile/src/satellites/ui/timeline.ts`
- Test: `contracts/ui/tests/web.test.mjs`, `mobile/__tests__/uiContract.test.ts`

**Interfaces** (the same names on both clients; TypeScript types shown):

```ts
// justified
export function clampRatio(value: unknown): number;
export interface JustifiedRow {count: number; height: number; full: boolean}
export function justifyRows(ratios: unknown[], width: number, gap: number, target: number): JustifiedRow[];

// timeline
export interface Stop {label: string; cursor: string | null; mark: string | null}
export function readStops(value: unknown, limit?: number): Stop[];
export function stopIndex(stops: Stop[], label: unknown): number;          // -1 when none
export function stopAt(count: number, fraction: number): number;           // -1 when count is 0
export function thumbFraction(count: number, index: number): number;
export function barMarks(stops: Stop[], height: number, minGap?: number): Array<{mark: string; offset: number}>;
export function markStep(stops: Stop[], index: number, direction: 1 | -1): number;
export function firstLoaded(labels: unknown[], label: string, opensAt: string | null): number;  // -1 when not known to be loaded
```

- [ ] **Step 1: write `justified.json`**: `{"_about": "...", "cases": [...]}` with these cases
  (heights to 2 decimals; a test compares with a tolerance of 0.01):

  | name | width, gap, target | ratios | rows (count, height, full) |
  | --- | --- | --- | --- |
  | a phone, landscapes then portraits | 360, 3, 118 | `[1.33, 1.33, 1.33, 0.75, 0.75, 0.75, 0.75, 1.78, 0.56]` | (2, 134.21, true) (3, 125.09, true) (3, 107.93, true) (1, 118, false) |
  | nothing | 360, 3, 118 | `[]` | none |
  | one picture stays at the target | 360, 3, 118 | `[1.5]` | (1, 118, false) |
  | ratios out of range, missing or wrong | 360, 3, 118 | `[10, 0.1, null, -1, "x", 1]` | (2, 123.1, true) (3, 118, true) (1, 118, false) |
  | a wide screen | 1200, 4, 200 | `[1.5, 0.67, 1.78, 1.33, 1, 0.75, 1.5, 1.5, 2.4, 0.5, 1.33, 1.33]` | (5, 188.54, true) (4, 193.17, true) (3, 200, false) |
  | a row that lands on the target closes there | 300, 0, 100 | `[1, 1, 1, 1.5]` | (3, 100, true) (1, 100, false) |
  | no width yet | 0, 3, 118 | `[1, 1]` | none |

- [ ] **Step 2: write `timeline.json`.** Its `stops`, in order, as `[label, cursor, mark]`:
  `["November 2026", null, "2026"]`, `["October 2026", "c1", "2026"]`,
  `["September 2026", "c2", "2026"]`, `["December 2025", "c3", "2025"]`,
  `["March 2025", "c4", "2025"]`, `["November 2019", "c5", "2019"]`. Its cases:

  | function | input | answer |
  | --- | --- | --- |
  | `readStops` | the six, plus `{"label": "October 2026", "cursor": "x"}`, `{"cursor": "y"}`, `"text"`, `{"label": 5}` | the six (a label already seen, a missing or non-text label and a non-object are left out) |
  | `readStops` | the six, limit 4 | the first four |
  | `readStops` | `null` | `[]` |
  | `stopIndex` | `"March 2025"`; `"May 2001"`; `null` | 4; -1; -1 |
  | `stopAt` (count 6) | 0; 0.5; 0.99; 1; -0.2 | 0; 3; 5; 5; 0 |
  | `stopAt` (count 0) | 0.5 | -1 |
  | `thumbFraction` (count 6) | index 0; index 5 | 1/12; 11/12 |
  | `barMarks` | height 600 | 2026 at 0, 2025 at 300, 2019 at 500 |
  | `barMarks` | height 60 | 2026 at 0, 2025 at 30 (2019, 20 px lower, is left out) |
  | `markStep` (+1) | from 1; from 3; from 5 | 3; 5; 5 |
  | `markStep` (-1) | from 4; from 3; from 0 | 3; 0; 0 |
  | `firstLoaded` | labels `[A, A, B, B, C]`, opensAt `A`: A; B; C; D | 0; 2; 4; -1 |
  | `firstLoaded` | the same labels, opensAt `null`: A; B | -1; 2 |

  A stop without `mark` has `mark: null` and opens no stretch of its own in `barMarks`.

- [ ] **Step 3: fixture-driven tests** in `web.test.mjs` and `uiContract.test.ts`, one `test`
  per fixture file, looping over its cases as the existing `documents.json` test does. Run both.
  Expected: fail, the modules do not exist.

- [ ] **Step 4: implement `clampRatio` and `justifyRows`** on both clients. The algorithm:

  ```
  rows = [], row = [], total = 0
  if width <= 0 or target <= 0: return []
  height(n, sum) = (width - gap * (n - 1)) / sum
  for each ratio r (clamped):
      loop:
          with = height(len(row) + 1, total + r)
          if with > target:            add r to row; next ratio
          if row is empty:             close [r] at `with`, full; next ratio
          without = height(len(row), total)
          if without / target <= target / with:
                                       close row at `without`, full; start again with r
          else:                        add r; close row at `with`, full; next ratio
  if row is not empty:                 close it at `target`, not full
  ```

  Heights are not rounded by the function.

- [ ] **Step 5: implement the timeline functions.** `stopAt` is
  `min(count - 1, max(0, floor(fraction * count)))`; `thumbFraction` is `(index + 0.5) / count`;
  a mark's `offset` is `index / count * height` of the first stop of each stretch of equal
  marks, left out when less than `minGap` (default 28) below the last one kept; `markStep(-1)`
  answers the first stop of the current stretch, or of the stretch before when `index` already
  is one; `firstLoaded` answers the first `i` where `labels[i] === label` and either `i > 0`
  and `labels[i - 1] !== label`, or `i === 0` and `opensAt === label`.

- [ ] **Step 6: run** both test files. Expected: pass. Run `npm run typecheck` and `npm run lint`.

- [ ] **Step 7: commit.**

---

### Task 3: Photos answers `ratio`, `previous`, `timeline` and `stop`

**Files:**
- Modify: `satellites/native/photo/gallery.py` (`read_paging`, `page`, `page_in_order`, `item`,
  `library_view`, and every caller of the two paging functions),
  `docs/satellites/photo.md`, `docs/reference/api.md` where it describes `cursor`
- Test: `engine/tests/test_photo_paging.py`, `engine/tests/test_photo_gallery.py`

**Interfaces:**
- `page(photos, limit, cursor, key=_newest_first) -> (chosen, next, previous)` and
  `page_in_order(photos, limit, cursor) -> (chosen, next, previous)`. Every view that pages
  answers `"previous"` beside `"next"`.
- A cursor is still the base64 of a JSON list of strings: two strings as today (the page after
  that position), or three with `"<"` first (the page **before** that position).
  `read_paging` accepts both and nothing else.
- `_ratio(photo) -> float | None`: width / height rounded to 4 decimals, the two swapped for a
  photo whose `metadata["orientation"]` is 5, 6, 7 or 8; `None` without both sizes.
- `_stops(ordered, label, mark, before) -> list`: `[{"label", "mark", "cursor"}]`, one per
  distinct `label(photo)` at its first occurrence in `ordered`; `cursor` is `None` for the
  stop at index 0, else `before(index)`, the forward cursor of `ordered[index - 1]`.
- `library_view` answers `"timeline"` and gives each item `"stop"`; `item()` gives `"ratio"`.

- [ ] **Step 1: paging tests** in `test_photo_paging.py`, on five photos `a` (newest) to `e`:

  ```python
  def test_a_page_names_the_page_before_it(self):
      first, following, before = gallery.page(photos, 2, None)
      self.assertEqual(ids(first), ["a", "b"]); self.assertIsNone(before)
      second, following, before = gallery.page(photos, 2, decode(following))
      self.assertEqual(ids(second), ["c", "d"])
      back, following_back, before_back = gallery.page(photos, 2, decode(before))
      self.assertEqual(ids(back), ["a", "b"]); self.assertIsNone(before_back)
      self.assertEqual(ids(gallery.page(photos, 2, decode(following_back))[0]), ["c", "d"])

  def test_the_page_before_a_position_stops_at_the_start(self):
      # before "b": only "a" is there, and nothing before it
      middle = gallery.page(photos, 3, decode(gallery.page(photos, 1, None)[1]))   # b, c, d
      back, _, before = gallery.page(photos, 3, decode(middle[2]))
      self.assertEqual(ids(back), ["a"]); self.assertIsNone(before)
  ```

  The same two for `page_in_order`, and one more: the page before a photo that has left the
  list starts at its recorded position. `read_paging` refuses a three-part cursor whose first
  part is not `"<"`, and a four-part one (`PagingError`). `decode` is what `read_paging` does
  to the `cursor` parameter.

- [ ] **Step 2: gallery tests** in `test_photo_gallery.py`:
  - `test_an_item_carries_its_displayed_proportions`: 4000 x 3000 gives 1.3333; the same with
    orientation 6 gives 0.75; a video 1080 x 1920 gives 0.5625; no width gives `None`.
  - `test_the_library_lists_a_stop_per_month`: photos in November 2026 (2), October 2026 (1) and
    March 2019 (1): `timeline` labels are those three in that order, marks `"2026"`, `"2026"`,
    `"2019"`, the first cursor `None`; asking the gallery with `limit=2` and the third stop's
    cursor answers a page whose first item is the March 2019 photo, with a `previous` that
    answers the October one. Every item's `stop` is its month. With `group="all"` the same
    stops, and no `group` on items.
  - `test_a_label_out_of_place_opens_no_second_stop` (review focus 4): photos ordered so that
    labels read November, December, November: two stops.
  - `test_grouped_by_camera_the_stops_are_the_cameras`: one stop per camera label, no `mark`,
    and the second stop's cursor answers a page starting at that camera's first photo.

- [ ] **Step 3: run** both files. Expected: fail (tuple of two, missing keys).

- [ ] **Step 4: implement.** The page before a position ends just before it and holds up to
  `limit` items; its `next` is the forward cursor of its last item, its `previous` the
  before-cursor of its first item unless it starts the list. A forward page that does not start
  at index 0 answers the before-cursor of its first item as `previous`.

- [ ] **Step 5: run** the Engine suite. Expected: pass.

- [ ] **Step 6: docs.** `docs/satellites/photo.md`: `ratio`, `previous`, `timeline`, `stop`,
  where the gallery routes are described. **Commit.**

---

### Task 4: natural rows on the web

**Files:**
- Modify: `mission_control/ui/gallery.js` (drawing the grid's body, `appendTiles`, the size
  pill's handler), `mission_control/ui/ui.css` (the media section, near line 1488)
- Test: `mission_control/tests/gallery.test.mjs`

**Interfaces:**
- Consumes: `justifyRows`, `clampRatio` (task 2).
- Produces, exported from `gallery.js`: `GRID_TARGETS = {small: 96, medium: 132, large: 200}`
  (the `--ui-tile` widths of `ui.css`) and `rowTarget(size, width)`: the target height, the
  grid's `width` itself for `full`.

- [ ] **Step 1: tests** in `gallery.test.mjs`:

  ```js
  test("a natural grid aims its rows at the height its size gives", () => {
      assert.deepEqual(GRID_TARGETS, { small: 96, medium: 132, large: 200 });
      assert.equal(rowTarget("medium", 900), 132);
      assert.equal(rowTarget("full", 900), 900);
      assert.equal(rowTarget("huge", 900), 132);
  });
  ```

  Run: `node --test mission_control/tests/gallery.test.mjs`. Expected: fail.

- [ ] **Step 2: implement.** A grid with `shape: "natural"` (and not `layout: "row"`) draws
  each group's tiles in row elements: a row's height and each tile's width come from
  `justifyRows` over the group's `item.ratio` values, the row's last tile taking what is left.
  Rows are grouped in chunks the browser skips off screen, as tiles are today (about 20 rows a
  chunk, with an intrinsic size from their heights). Rows are computed again, moving the
  existing tile elements rather than drawing them again, when tiles are added, when the person
  changes the size, and when the grid's width changes (a `ResizeObserver`; nothing before the
  first non-zero width). After a recomputation the item at the top of the screen is scrolled
  back to where it was. A tile's image keeps `object-fit: cover`. Other shapes are untouched.

- [ ] **Step 3: check in the browser** with the demo engine (an isolated data directory, a
  copy of Photos' `ui.json` with `"shape": "natural"` and `"ratio": "$.ratio"` on the Library
  grid): rows fill the width at the three sizes; the last row of a month is not stretched;
  headings, the play badge, the heart, a selection and the viewer work; resizing the window
  keeps the top item; a square grid (Albums) is unchanged. Take a screenshot of each.

- [ ] **Step 4: commit.**

---

### Task 5: natural rows on Android, and Photos turns them on

**Files:**
- Modify: `mobile/src/satellites/ui/MediaGrid.tsx` (`Row`, the `rows` and layout memos near
  line 545, `Tile`, `gridColumns` callers), `satellites/native/photo/ui.json`,
  `docs/satellites/photo.md`, `CHANGELOG.md`
- Test: `mobile/__tests__/uiMediaGrid.test.tsx`, `mobile/__tests__/mediaGridZoomDensity.test.tsx`

**Interfaces:**
- Consumes: `justifyRows` (task 2); `ratio` on Photos' items (task 3).
- Produces: a `tiles` row may carry `height: number` and `widths: number[]`; exported
  `rowTargetFor(width: number, columns: number): number`, the tile width a square grid of
  `columns` gives (`(width - GAP * (columns - 1)) / columns`).

- [ ] **Step 1: tests.**
  - `uiMediaGrid.test.tsx`, "draws a natural grid in rows that fill its width": a grid 360 wide
    at three columns, `shape: 'natural'`, items with ratios 1.33, 1.33, 1.33, 0.75: two rows, the first with two
    tiles whose widths sum (with the gap) to 360 and whose heights are equal, the second with
    two tiles at the target height, not filling the width.
  - "an item without a ratio is a square tile".
  - `mediaGridZoomDensity.test.tsx`, "a natural grid's rows follow the columns the person
    pinched to": `rowTargetFor(360, 3)` is 118, `rowTargetFor(360, 2)` is 178.5; after a pinch
    from 3 to 2 columns, `firstEntryFrom` / `rowOfEntry` still find the item that was at the top.
  - "a grid with no width yet draws no row and throws nothing" (review focus 1).

  Run: `cd mobile && npx jest uiMediaGrid mediaGridZoomDensity`. Expected: fail.

- [ ] **Step 2: implement.** With `shape: 'natural'`, the `rows` memo builds each group's
  `tiles` rows from `justifyRows` at `rowTargetFor(width, columns)` (a `full` grid: the width
  itself), heights and widths rounded to whole dp with the last tile of a full row taking the
  remainder; the layout memo uses each row's height (plus the text height when tiles have a
  title). `Tile` takes its width and height from the row. The shelf, the picker and other
  shapes are untouched.

- [ ] **Step 3: run** `npm test`, `npm run typecheck`, `npm run lint`. Expected: pass.

- [ ] **Step 4: Photos.** In `ui.json`, the grids `library`, `search-results` and `album` take
  `"shape": "natural"` and `"ratio": "$.ratio"` in `item`. Run the Engine suite (it validates
  every `ui.json`).

- [ ] **Step 5: emulator.** Build the release APK (`mobile/scripts/build-release.ps1 -JavaHome
  <a JDK 17> -AllowDirty`, without redirecting its output), install it with
  `adb -s emulator-5554 install -r`, open the demo server's Photos: rows fill the width,
  upright and landscape photos and videos keep their proportions, a pinch changes the row
  height and keeps the top item, the floating player's inset still applies.

- [ ] **Step 6: docs and commit.** `docs/satellites/photo.md` and `CHANGELOG.md` (Unreleased,
  Added; "needs a new APK").

---

### Task 6: the page before, and a jump, on the web

**Files:**
- Modify: `mission_control/ui/listpaging.js`, `mission_control/ui/gallery.js` (the grid's
  sentinels, the viewer's step before the first item)
- Test: `mission_control/tests/listpaging.test.mjs`

**Interfaces:**
- Produces, on what `createListPaging(host)` returns:
  - `rows(block, scope)`: the run (after a jump, no longer the page data's own rows);
  - `status(block)` also answers `previous: boolean`, `loadingPrevious: boolean`,
    `errorPrevious: string | null`;
  - `loadPrevious(block): Promise<any[]>`: the rows put before the run (empty when none);
  - `jump(block, cursor: string | null): Promise<any[]>`: replaces the run with the page at
    `cursor` (`null`: the page data's own rows and cursors);
  - `mark(block, key: string | null)`: the row at the top of the screen, for a refresh;
  - `origin(block): string | null | undefined`: the cursor the run began at; `undefined` once
    a page has been put before it, and `null` when the run begins at the collection's start
    (from the page data, or because the last page before it had no `previous`).
- Each page of the run remembers the cursor that loaded it (the page data's: `null`).
- A list or media-list (no `previous` in its `more`) behaves exactly as before.

- [ ] **Step 1: tests** in `listpaging.test.mjs`, with a `load` stub answering
  `{items, next, previous}` by cursor:
  - "the page before the run comes from the cursor the provider gave, and is put before it".
  - "one page before at a time, and a row is never shown twice".
  - "a page before that brings nothing new ends the loading before" (review focus 2): the stub
    answers rows already held with the same `previous`; `status(block).previous` is false after.
  - "a failed page before says why, and the next try asks again" (`errorPrevious`).
  - "a jump replaces the run with the page at a cursor": `rows` are that page's, `status` has
    both `more` and `previous`, `origin` is the cursor.
  - "a jump to the start is the page data again" (`jump(block, null)`, no request).
  - "of two jumps, only the last one's page is kept" (review focus 3): the first resolves after
    the second.
  - "a page on its way when a jump starts is dropped".
  - "a refresh of the same collection loads the page that held the marked row, then as many
    after it": after a jump and one more page, `mark(block, key of a row of the second page)`,
    new page data: the requests are that page's cursor, then nothing more (it was the last
    loaded); rows start at that page.
  - "when the marked row is gone after the refresh, the run still starts at its page" (review
    focus 5).
  - The ten existing tests still pass unchanged.

  Run: `node --test mission_control/tests/listpaging.test.mjs`. Expected: the new ones fail.

- [ ] **Step 2: implement** in `listpaging.js`.

- [ ] **Step 3: the grid.** In `gallery.js`: a second sentinel above the grid's first tile loads
  the page before when it comes near (and `status.previous` holds), with "Loading" and "Try
  again" as below; the tiles are put before the others and the scroller's `scrollTop` is
  raised by the height added, in the same frame. A selection keeps its items, with their data,
  when a jump replaces the run, so its actions still run on them; "Select all" stays every
  item of the run. `mark` is called with the top item's key as
  the person scrolls (throttled). The viewer, on its first item with a page before, loads it
  and stays on its item.

- [ ] **Step 4: check in the browser** with a demo `ui.json` whose Library `more` has
  `"previous": "$.previous"`: open `gallery?...&cursor=<a stop's cursor>` through a temporary
  jump from the console, scroll up across two pages: nothing moves under the pointer; favourite
  a photo there: the grid stays on it; select two photos, jump, and run the selection's action:
  both are acted on.

- [ ] **Step 5: run** `node --test mission_control/tests/*.test.mjs contracts/ui/tests/web.test.mjs`. **Commit.**

---

### Task 7: the page before, and a jump, on Android

**Files:**
- Create: `mobile/src/satellites/ui/gridRun.ts`
- Modify: `mobile/src/satellites/ui/MediaGrid.tsx` (the paging block of `useMediaGrid` near
  line 232, `VirtualMediaGrid`, `MediaViewer`), `mobile/src/satellites/ui/offline.ts`
  (`keptPages`, `GridPages`)
- Test: `mobile/__tests__/uiGridRun.test.ts` (new), `mobile/__tests__/uiPaging.test.tsx`,
  `mobile/__tests__/uiOfflinePage.test.tsx`

**Interfaces:**

```ts
// gridRun.ts
export interface RunPage {cursor: string | null; items: any[]}   // the cursor that loaded it; null: the page data
export interface Run {pages: RunPage[]; next: string | null; previous: string | null; origin: string | null | undefined}
export type KeyOf = (item: any, index: number) => string;
export function startRun(items: any[], next: string | null, previous: string | null, origin: string | null): Run;
export function runItems(run: Run): any[];
export function withPageAfter(run: Run, cursor: string, items: any[], next: string | null, keyOf: KeyOf): Run;
export function withPageBefore(run: Run, cursor: string, items: any[], previous: string | null, keyOf: KeyOf): Run;
export function pageHolding(run: Run, key: string, keyOf: KeyOf): RunPage | null;
```

- `withPageBefore` sets `origin` to `undefined` unless the new `previous` is null (then `null`:
  the run now begins at the collection's start); when no item is new it answers a run whose
  `previous` is null. `withPageAfter` ends the run (`next: null`) when the cursor repeats.
- `MediaGridModel` gains `hasPrevious: boolean`, `loadingPrevious: boolean`,
  `loadPrevious(): void`, `jumpTo(cursor: string | null): void` and `origin`.
- `GridPages` gains `previous: string | null` and each kept page its cursor, so an offline copy
  comes back as the same run.

- [ ] **Step 1: a spike, thrown away.** On the emulator, in a scratch screen, a `FlatList` with
  `getItemLayout` and 200 rows of mixed heights: put 30 rows before the first while scrolled to
  row 5, once with `maintainVisibleContentPosition={{minIndexForVisible: 0}}`, once by raising
  the offset by the added height in the same commit. Keep whichever shows no visible jump on a
  release build; write the choice and why in the commit message of this task. Delete the screen.

- [ ] **Step 2: tests** in `uiGridRun.test.ts` for the pure functions (a page after and before,
  duplicates left out, a page before with nothing new, a repeated cursor, `pageHolding`), and
  in `uiPaging.test.tsx`:
  - "loads the page before its first item, and puts it before" (the model's `loadPrevious`).
  - "a page before that brings nothing new ends the loading before" (review focus 2).
  - "a jump replaces what the grid holds with the page at a cursor".
  - "of two jumps, only the last one's page is shown" (review focus 3).
  - "a selection made before a jump still runs on its items".
  - "after a refresh the grid reloads the page of the item at the top, and shows the next one
    when it is gone" (review focus 5).
  - "the viewer, on the first item, moves into the page before".
  - `uiOfflinePage.test.tsx`: "a kept grid comes back with its page before".

  Run: `cd mobile && npx jest uiGridRun uiPaging uiOfflinePage`. Expected: fail.

- [ ] **Step 3: implement.** `useMediaGrid` holds a `Run` in place of `extra`, `pages` and
  `cursors`; the stale-page token covers every load and every jump. `VirtualMediaGrid` calls
  `loadPrevious` when the first rows come near the top of the screen, with the spike's way of
  keeping the screen still, and remembers the top item's key for a refresh.

- [ ] **Step 4: run** `npm test`, `npm run typecheck`, `npm run lint`. Expected: pass. **Commit.**

---

### Task 8: the timeline bar on the web

**Files:**
- Modify: `mission_control/ui/timeline.js` (the bar's element, beside the pure functions),
  `mission_control/ui/gallery.js`, `mission_control/ui/ui.css`
- Test: `mission_control/tests/timeline.test.mjs` (new)

**Interfaces:**
- Consumes: the pure functions (task 2); `jump`, `origin`, `status` (task 6).
- Produces: `createTimelineBar({stops, onSeek(index, final), reducedMotion}) ->
  {element, show(index), setHeight(px), destroy()}`. `onSeek` is called with `final: false`
  while the person drags and `true` on release, a press, a key, or 250 ms without movement.
- Produces, exported from `gallery.js`: `seekTarget(labels, stops, index, origin)`: the index
  in the run of the stop's first item when it is known to be loaded (`firstLoaded`, with
  `opensAt` the label of the stop whose cursor is `origin`, or the first label when `origin`
  is `null`), else -1.

- [ ] **Step 1: tests** in `timeline.test.mjs`:
  - `seekTarget` on labels `[A, A, B]`: origin `null` (stops A, B, C with cursors null, c1, c2):
    A is 0, B is 2, C is -1; origin `"c1"` on labels `[B, B, C]`: B is 0, C is 2, A is -1;
    origin `undefined`: only stops that follow another are found.
  - With a small DOM stub (the pattern of `mission_control/tests/motion.test.mjs` or
    `picker.test.mjs`): the bar has `role="slider"`, `aria-valuetext` the label shown,
    `aria-valuemin` 0 and `aria-valuemax` `stops.length - 1`; ArrowDown, ArrowUp, PageDown,
    PageUp, Home and End call `onSeek` with the stop `stopAt` / `markStep` give and
    `final: true`; a pointer move calls it with `final: false` and release with `true`.

  Run: `node --test mission_control/tests/timeline.test.mjs`. Expected: fail.

- [ ] **Step 2: implement the bar and its styles**: a track on the right edge of the grid's
  scroller, a pill thumb, the bubble to its left with the stop's label, the marks along the
  track while dragging; tokens only (near-black surface, the accent for the thumb while
  dragged); shown on scroll, hover and focus, hidden 1.5 s later; no fade with reduced motion.

- [ ] **Step 3: the grid.** A grid with `timeline`, `more.previous`, `item.key` and at least two
  stops (`readStops`), that is the page's own scrolling content, shows the bar. On scroll, the
  top item's `at` gives `stopIndex`; `-1` leaves the thumb where it is. On `onSeek`: when
  `seekTarget` finds the item, scroll to it (at once during a drag); otherwise, when `final`,
  `paging.jump(block, stop.cursor)`, draw the run from the top, and show the bar's label
  meanwhile. A jump failing shows the usual error with "Try again".

- [ ] **Step 4: check in the browser** with the demo library spread over several years and the
  full demo `ui.json`: the thumb follows the month on screen; dragging to the oldest year and
  releasing shows that month after one request (the network panel); scrolling up from there
  reaches the newer months without a jump of the page; keyboard on the focused bar; grouping by
  camera gives one stop per camera; "All" has stops and no headings. Screenshots.

- [ ] **Step 5: run** the web tests. **Commit.**

---

### Task 9: the timeline bar on Android

**Files:**
- Create: `mobile/src/satellites/ui/TimelineBar.tsx`
- Modify: `mobile/src/satellites/ui/MediaGrid.tsx` (`VirtualMediaGrid`)
- Test: `mobile/__tests__/uiTimelineBar.test.tsx` (new), `mobile/__tests__/uiPaging.test.tsx`

**Interfaces:**
- Consumes: the pure functions (task 2); `jumpTo`, `origin`, `hasPrevious` (task 7).
- Produces: `<TimelineBar stops index onSeek={(index, final) => ...} bottomInset />`, and
  exported from `MediaGrid.tsx` `seekTarget(labels, stops, index, origin)` with the web's rule.

- [ ] **Step 1: tests.**
  - `uiTimelineBar.test.tsx`: `seekTarget` with the web's cases; the bar is an adjustable
    accessibility element whose value text is the stop's label, and increment / decrement call
    `onSeek(index +/- 1, true)` within range; a drag calls `onSeek(i, false)` then
    `onSeek(i, true)` on release; fewer than two stops renders nothing.
  - `uiPaging.test.tsx`: "a grid with a timeline shows the bar at the stop of its top item",
    "seeking a stop that is not loaded jumps to its cursor on release, and not before".

  Run: `cd mobile && npx jest uiTimelineBar uiPaging`. Expected: fail.

- [ ] **Step 2: implement.** The bar sits over the list's right edge, its touch area 32 dp wide,
  ending above the floating player through `FloatingPlayerInset` (no offset of its own); the
  list's own scroll indicator is hidden while a bar is shown. It appears on scroll and leaves
  1.5 s later (at once with reduced motion). A seek within the run scrolls with
  `scrollToOffset` from the known row layout, never animated during a drag.

- [ ] **Step 3: run** `npm test`, `npm run typecheck`, `npm run lint`. **Commit.**

---

### Task 10: Photos turns the bar on; docs; the run on the emulator

**Files:**
- Modify: `satellites/native/photo/ui.json`, `docs/satellites/photo.md`,
  `docs/reference/ui-contract.md` (anything the build changed), `CHANGELOG.md`,
  `docs/project/remaining-work.md`, `CLAUDE.md` ("Current state"),
  `docs/project/media-grid-timeline-design.md` (status: implemented)
- Test: `engine/tests/test_photo_gallery.py`

- [ ] **Step 1: test**, `test_the_library_grid_declares_its_rows_and_its_timeline`: in
  `ui.json`, the `library` grid has `shape` `natural`, `item.ratio` `$.ratio`,
  `more.previous` `$.previous` and `timeline` `{"stops": "$.timeline", "at": "$.stop"}`; the
  `album` and `search-results` grids have `shape` `natural`, and neither `previous` nor
  `timeline`; the page's `offline.omit` is unchanged. Expected: fail.

- [ ] **Step 2: `ui.json`**, then the Engine suite. Expected: pass.

- [ ] **Step 3: every check** of `CLAUDE.md`: the Engine suite, the web contract and Mission
  Control tests, `npm test`, `npm run typecheck`, `npm run lint`, and the release APK.

- [ ] **Step 4: the run, both clients**, on the demo engine with a generated library of a few
  hundred photos and videos spread over at least six years, upright and landscape. On the
  emulator and in the browser: the rows; the bar follows the month; a drag to the oldest year;
  scrolling back up; a favourite in the middle of the collection keeps the place; a selection
  kept across a jump and deleted; the viewer swiped back past the first loaded item; the three
  groupings; rotation of the emulator; the page offline (airplane mode) shows what it kept and
  a jump there says it could not load. Screenshots of each for the owner. Remove the demo
  server from the app afterwards and stop the demo engine.

- [ ] **Step 5: docs and commit.** `CHANGELOG.md` (Unreleased, Added, "needs a new APK"), the
  current state in `CLAUDE.md` and `remaining-work.md`, the design's status line. One follow-up
  goes into `remaining-work.md`, not into this plan: a photo imported before its EXIF
  orientation was read has no orientation in its record, so an upright one keeps a landscape
  `ratio` and is cropped in its tile (never distorted) until its metadata is read again.
