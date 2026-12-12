# UI contract

StarCore's clients know **UI contracts and capabilities**, not individual Satellites. A
Satellite describes its interface as data, using reusable blocks; Mission Control and the
Android app each render that description with their own platform components. A new Satellite
therefore needs no client update, unless it introduces a genuinely new native capability.

This page is the specification of **UI contract 1.2** (`starcore.ui/1.2`), released with StarCore 0.1.0.
Each minor only adds to the one before: every 1.0 document is a valid 1.1 and 1.2 document,
and keeps working on clients that know only 1.0. What arrived in 1.1 and 1.2 is marked
where it is described. It covers what is implemented today and what is still the target. The closed vocabulary itself is
machine-readable in [`contracts/ui/vocabulary.json`](../../contracts/ui/vocabulary.json).

- [Two ways a Satellite gets an interface](#two-ways-a-satellite-gets-an-interface)
- [Two kinds of capability](#two-kinds-of-capability)
- [The document](#the-document)
- [Blocks](#blocks)
- [Media: image and media-list](#media-image-and-media-list)
- [Media gallery: media-grid](#media-gallery-media-grid)
- [Search and map](#search-and-map)
- [Bindings](#bindings)
- [Actions](#actions)
- [Formats](#formats)
- [Dashboards, headers and widgets](#dashboards-headers-and-widgets)
- [Shared blocks and Satellite capabilities](#shared-blocks-and-satellite-capabilities)
- [Discovery, caching and rediscovery](#discovery-caching-and-rediscovery)
- [Versions and negotiation](#versions-and-negotiation)
- [Trust and validation](#trust-and-validation)
- [Conformance tests](#conformance-tests)
- [Current implementation and target](#current-implementation-and-target)
- [Migration](#migration)

## Two ways a Satellite gets an interface

| Mechanism | File | Web | Android | Status |
|---|---|---|---|---|
| **UI document** | `ui.json` | shared renderer (`mission_control/ui/renderer.js`) | shared renderer (`SatelliteUiScreen`) | contract 1.2 - the default for new Satellites |
| **Mission Control page** | `mission_control/page.js` | the Satellite's own ES module | - | kept: a trusted, first-party extension for the web |

A validated `ui.json` comes first on both clients. A Satellite that also ships `page.js` keeps
it as the web's fallback, used when its document is missing or refused, and in Developer
Mode Mission Control can show either: the button beside the Satellite's title switches
between the shared interface and the Satellite's own page, so a migration can be compared
side by side before the old page is retired. Status is the first Satellite to make that
move (1.1; its page is gone since). Photo follows in 1.2: its document was a **preview** (see
[The document](#the-document)) until it reached parity, and is now its default interface, with
its own page and screens kept in Developer Mode until they were retired. Music followed the
same path (A1-A10 of `docs/reference/media-audio.md`): its document is its only interface.
File Explorer's document, a preview until F6, is now its only interface on both clients; its
`page.js` was retired in F7 (see [Migration](#migration)). Those
implementations are the behavioural reference for the capabilities still to come, not code
to be thrown away.

The desktop app (`docs/reference/desktop.md`) is not a renderer of its own: it is Mission
Control's renderer in a host, with exactly the web client's capabilities, so nothing here
changes for it.

## Two kinds of capability

**Client capabilities** are what a client can do on its device beyond drawing blocks: native
audio playback, biometric prompts, background tasks, a screen that can't be captured. They
belong to Mission Control or the Android app, and only a client update adds one.

**Satellite capabilities** are services one Satellite provides to the others through the
Engine: listing files, a media library, an audio stream. A Satellite declares them in its
manifest (`provides`), the Engine keeps the registry (`GET /api/catalog`), and any interface
can use one without knowing which Satellite provides it.

A shared block joins the two. The `file-browser` block, for example, is drawn by each client
(client side) and browses through whichever Satellite provides `files.browse` (Satellite
side). Every Satellite can embed it - a future StarCore AI Satellite could offer a file
picker without depending on File Explorer.

## The document

A Satellite ships `ui.json` beside its `satellite.toml`. It is a static file: the live data
comes from the Satellite's ordinary routes, through bindings.

```json
{
  "contract": "starcore.ui/1.0",
  "title": "Notes",
  "requires": {"client": [], "capabilities": ["files.browse"]},
  "entry": "home",
  "navigation": [
    {"page": "home", "label": "Notes", "icon": "file-text"},
    {"page": "settings", "label": "Settings", "icon": "settings"}
  ],
  "pages": {
    "home": {
      "source": {"route": "notes", "refresh": 30},
      "blocks": [
        {"type": "list", "items": "$.notes", "empty": "No notes yet.",
         "item": {"title": "$.title", "subtitle": "$.updated"},
         "action": {"navigate": "note", "params": {"id": "$.id"}}}
      ]
    },
    "note": {
      "title": "$.title",
      "params": ["id"],
      "source": {"route": "notes/{$params.id}"},
      "blocks": [{"type": "text", "text": "$.body"}]
    },
    "settings": {"blocks": []}
  }
}
```

| Key | Meaning |
|---|---|
| `contract` | `starcore.ui/<major>.<minor>` - required. See [Versions](#versions-and-negotiation). |
| `title` | Optional display name; clients fall back to the Satellite's name. |
| `requires` | Optional. `client`: client capabilities the whole interface needs; `capabilities`: Satellite capabilities it needs. A client that can't meet them shows why instead of the interface. |
| `entry` | The page that opens first. It can't require params. |
| `navigation` | Optional top-level pages: tabs on both clients. Each names a `page`, a `label`, an optional `icon` from the shared set and, from 1.1, `developer: true` for a page shown only in Developer Mode. |
| `layout` | 1.2 (change 13), optional: where the navigation sits. `tabs` (the default) puts it on a row of pill tabs above the page; `sidebar` puts it in a column beside every page, the active page marked by the accent, on a client wide enough for one. Mission Control folds the column to its icons when the page gets narrow and goes back to tabs when it is narrower still; the Android app always draws tabs. Both are templates a Satellite picks from. |
| `header` | 1.1, optional: blocks shown above the navigation on every top-level page, with a `source` of their own - see [Dashboards, headers and widgets](#dashboards-headers-and-widgets). |
| `widgets` | 1.1, optional: up to 4 summaries a client may show outside the Satellite (Home). |
| `preview` | 1.2, optional `true`: the document doesn't replace the Satellite's own interface yet. A client that has one (a `page.js` on the web, a screen of its own in the app) keeps opening it and offers the document in Developer Mode; a client without one opens the document. The listing reports it as `ui.preview`. Without it, the document is the default and Developer Mode offers the Satellite's own interface instead, on both clients. |
| `audio` | 1.2 (change 9), optional: what the client's audio host adds to its player while it plays from this Satellite - see [The player's additions](#the-players-additions). |
| `protected` | 1.2, optional `{capability, setup, forgot?}`: the document belongs to a store its own Satellite keeps locked, and a client unlocks it before showing any page - see [Protected documents](#protected-documents). |
| `transfers` | 1.2 (change 19), optional `true`: the client's own transfers screen - see [Transfers](#transfers). Only a boolean; refused in a protected document. |
| `pages` | Page id (lower case, digits, `-`, `_`) to page. |

A **page** has `blocks` and optionally:

- `title`: text or a binding, shown on detail pages;
- `params`: the names it must be opened with;
- `source`: `{route, refresh}`, the Satellite route (a template, see [Actions](#actions))
  whose JSON response is the page's data, refetched every `refresh` seconds (at least 2) while
  the page is visible;
- `sources` (1.1): up to 4 more, `{name: {route, refresh}}`, each loaded and refreshed on its
  own and bound as `$sources.<name>`. They are supplementary: one that fails leaves its blocks
  empty and the page standing;
- `state` (1.1): the page's own values, `{key: default}` - what a `choice` selects - bound as
  `$state.<key>`. Route templates may use them, so a choice can change what the page loads;
- `template` (1.1): `stack` (the default) or `dashboard`;
- `offline` (1.2): `true` lets the client keep the page's data - and the pages a `media-grid`
  on it loaded after that - to show while StarCore can't be reached. Its `source` may depend on
  `$state` only where a `choice` on the page sets it (a few fixed values, one kept collection
  each), never on a search's text. See [Offline pages](#offline-pages);
- `follows` (1.2, change 9): Satellite capabilities whose state the client keeps, so far only
  `audio.session` (its likes and preferences). When the client itself changes that state
  elsewhere (a like in the player), the page loads its sources again. The document's own
  Satellite must provide the capability;
- `back` (1.2, change 12): `false` when a detail page carries its own way out (an Up action in
  its `actions` row, a breadcrumb), so Mission Control leaves out the Back it draws beside the
  page's title. The Android app keeps its header's back and the system's, which are how a
  person leaves any pushed screen there.

While a page is visible, its sources refresh on their own; a hidden browser tab or an app in
the background polls nothing. When a refresh fails, the page keeps what it last showed,
dimmed, under a notice saying since when; when the first one fails, it says so with a way
to try again.

Pages listed in `navigation` (and the entry page) are top-level. Any other page is a detail
page, which clients open on top with a way back. On Android, that is a pushed screen.

Keys starting with `_` are comments and are ignored.

### Protected documents

A Satellite that keeps a store locked declares it in its document (1.2):
`"protected": {"capability": "media.vault", "setup": "setup", "forgot": "forgot"}`.

- **What it may name:** only a capability the vocabulary's `protected_capabilities` lists. So
  far that is `media.vault`, whose provider must offer `status`, `unlock`, `lock` and `keep`. The
  Engine accepts it only when the document's own Satellite provides that capability. `setup`
  must name a page without params, and so must `forgot`, which is optional.
- **What it can't have:** an offline page, widgets or a `share` action. The Engine refuses all
  three, and both clients refuse the first two and hide the third.

The client, not the document, decides what of it shows:

- **Status first.** Before any page it asks the provider's `status`, and fetches nothing of a
  page before the answer.
  - Not configured, no PIN, an unreadable PIN or a security problem: the `setup` page, whose
    routes the Satellite serves without an unlock.
  - Locked: the client's own unlock card, a PIN with biometrics on Android where the phone
    enrolled. It asks `unlock` for a full unlock of this session. The document supplies no
    field for it.
  - "Forgot your PIN?" on that card, when the document names `forgot`: the `forgot` page in
    place of the card, whose routes the Satellite serves without an unlock, as the setup
    page's. Nothing is unlocked meanwhile. Its way back (and Android's back gesture) asks
    `status` again, and so does its action: a new PIN set with a recovery key leads back to
    the card.
  - Open: the page.
- **A `401` or `403`** from any of the document's routes asks `status` again. Locked again
  means the card, never an error page with the store's content still behind it, and what was
  fetched while open is forgotten.
- **`keep`** runs every 30 seconds while the document shows, so the unlock outlives the
  server's idle time. "Shows" means a visible tab, or a focused screen with the app in the
  foreground. A refused `keep` asks `status` again.
- **It locks** when the document closes, when the server or session changes, and when it stays
  hidden for 10 seconds.
  - Hidden means a hidden tab, the app in the background, or every screen of the document
    covered.
  - The grace leaves room for the system's file picker, or a file opened in another tab. Shown
    again after it, the client asks `status` again.
  - `lock` is best effort: the server's idle time ends the unlock anyway.
- **It keeps nothing:** no offline copy, no widget, no share.
  - On Android every image the shared renderers draw is fetched with the session into memory
    and shown as a data URI, never through the image loader's disk cache
    (`src/satellites/ui/memoryImages.tsx`).
  - The app's window is `FLAG_SECURE` (`secure.screen`): no screenshots, and a blank card in
    recent apps. A Modal is a window of its own, so the media viewer and the app's prompts for
    secrets set the flag on theirs (`src/components/SecureWindow.tsx`).
  - The app hides a `download` with `open`, because handing the file to a viewer leaves a copy
    in its cache. A plain download stays: saving a file is the person's own choice.
  - Mission Control hides `share` and opens files as for any document.
- **One gate per document**, for one session on one server. On Android the entry screen and
  every detail page pushed over it share it, so moving between them neither asks again nor
  locks.

The rules are `mission_control/ui/vault.js` and `mobile/src/vault/gate.ts`. The unlock cards are
Mission Control's PIN prompt (`mission_control/ui/secure.js`) and the app's
`mobile/src/vault/VaultUnlock.tsx`, the ones the `secure` action uses too.

- **After every action it ran** (a successful route action) the client asks `status` again,
  quietly: an open store stays as it is, but a new PIN ends every unlock (the card follows), a
  first PIN locks a store that was being set up, and a delink goes back to the setup page.

#### Secrets and reveal

Only an action of a protected document may ask for a secret or show one (1.2). The document
names what; the client asks and shows it in dialogs of its own, whose words name the Satellite
asking, so no document can draw a field that takes a PIN.

```json
{"route": "pin", "secrets": {"current_pin": {"kind": "pin"}, "pin": {"kind": "pin", "new": true}}}
{"route": "encryption/recovery_key", "secrets": {"pin": {"kind": "pin"}}, "reveal": "recovery_key"}
```

- **`secrets`**: `{key: {kind, new?}}`, at most 3, kinds from the vocabulary's `secret_kinds`
  (`pin`, `recovery-key`). Before the request, after `confirm`, the client asks for each in
  turn; a new PIN (`"new": true`) twice, from the start again while the two differ. Each value
  goes into the request's body under its key and nowhere else: never `$form`, `$state`, storage,
  a notice or a log, and the client drops it once the request is done. Cancelling any prompt
  sends nothing.
- **`reveal`**: a field of the answer the client shows once, in its own dialog, with a copy
  button and a switch saying it was stored, which the dialog waits for. The field is taken out
  of the answer first, so a notice or `then` never sees it, and kept nowhere.
- **Where:** a route action (a button, a form's submit, a viewer's action) with `POST`. The
  Engine refuses `secrets` or `reveal` outside a protected document, with `GET`, in a selection
  or a tile's quick actions, a secret's key also in `body` or a form's fields, and an unknown
  kind; both clients refuse such a document too.

The rules are `mission_control/ui/secrets.js` (with its dialogs) and
`mobile/src/satellites/ui/secrets.ts` with `SecretPrompt.tsx`.

The server is what protects the store. Every route of the Satellite asks for the unlock,
whatever a client shows. An unlock also ends by itself after the provider's idle time without a
request to the store's routes or to `keep` (`idle_seconds` in `status`, 90 seconds for the
Locked Folder). `status` never extends it.

## Blocks

| Block | Required | Optional | What it is |
|---|---|---|---|
| `heading` | `text` | | a section heading |
| `text` | `text` | `style`: `body`, `caption`, `mono` | a paragraph |
| `field` | `label`, `value` | `format`, `unit`, `tone` | a label and its value |
| `metric` | `label`, `value` | `format`, `unit`, `max`, `tone` | a prominent value, with a bar when `max` is set |
| `card` | `blocks` | `title` | a group of blocks (nested at most 4 deep) |
| `list` | `items`, `item` | `empty`, `action`, `more` (1.2) | rows from an array; `item` maps `title`, `subtitle`, `value`, `icon` and `format` (`{subtitle, value}`) for each one; `more` loads a long list page by page, as a media-grid's does (see "Paging a list" below); `selected` (1.2, change 17), a binding to the row's own value, marks the row the page was opened on with the accent (a selected state for screen readers) and scrolls the page to it once |
| `button` | `label`, `action` | `style`: `primary`, `secondary`, `danger` | runs an action |
| `actions` (1.2) | `blocks` | | a page's actions on one row: up to 8 `button` and `dropdown` blocks, wrapping where the screen is narrow - see [An actions row](#an-actions-row) |
| `dropdown` (1.2) | `label`, `blocks` | `style` | a button of an `actions` row that opens a panel of blocks under it (a form, a few buttons); only allowed in an `actions` row |
| `toggle` | `label`, `value`, `action` | `description` | an on/off switch; the action gets the new value as `$value` |
| `slider` | `label`, `value`, `min`, `max`, `action` | `step`, `format`, `unit` | a range; the action runs once, on release, with `$value` |
| `form` | `fields`, `submit` | | inputs (`text`, `number`, `select`, `toggle`, and `rows` (1.2), see "Repeatable rows" below) and a submit action that gets them as `$form` |
| `file-browser` | `capability` | `select`: `none`, `directory`, `file`; `action`; `label` | the shared file browser - see [Shared blocks](#shared-blocks-and-satellite-capabilities) |
| `chart` (1.1) | `series` | `title`, `kind`: `columns` (default) or `bars`, `format`, `unit`, `max`, `from`, `to`, `resolution`, `empty` | a time series - see below |
| `table` (1.1) | `rows`, `columns` | `empty` | rows from an array, one cell per column - see below |
| `choice` (1.1) | `key`, `options` | `label` | a segmented control that sets the page state `key`; `options` are `[{value, label}]`, at most 8 |
| `status` (1.1) | `label` | `tone`, `detail` | a state as a dot and a word, never colour alone ("Healthy", "2 warnings") |
| `code` (1.1) | `value` | `label`, `copy` | text or JSON, folded under `label`, with a Copy button when `copy` is true |
| `image` (1.2) | `src` | `alt`, `caption`, `size`, `shape`, `fit` | an image from one of the Satellite's own routes - see [Media](#media-image-and-media-list) |
| `media-list` (1.2) | `items`, `item` | `empty`, `action`, `size`, `shape`, `more`, `quick`, `menu` | rows with a thumbnail; `item` maps `title`, `subtitle`, `meta`, `image`, `format` (`{subtitle, meta, group}`), `key`, `group` and `audio` - see [Media](#media-image-and-media-list) |
| `media-grid` (1.2) | `items`, `item` | `empty`, `action`, `open` or `viewer`, `quick`, `menu`, `selection`, `size`, `shape`, `more`, `layout`, `timeline` (change 20) | a grid of images and videos with the shared viewer and selection, or one row of tiles (a shelf) - see [Media gallery](#media-gallery-media-grid) |
| `search` (1.2) | `key` | `label`, `placeholder` | a search field that sets the page state `key` as the person types - see [Search and map](#search-and-map) |
| `breadcrumb` (1.2) | `items`, `item` | `action` | the way down to the current place on one scrolling row: `item` maps `title`; every entry but the last runs `action` with itself as the scope, the last is where the person is and is not pressable. A client draws pills (web) or a horizontally scrolling row of pills (Android), kept scrolled to the end |
| `map` (1.2) | `items`, `item` | `empty`, `action` or `viewer` | located items on an interactive map, in clusters, opening the shared viewer - see [Search and map](#search-and-map) |

1.1 also adds:

- to `field` and `metric`: `detail`, a line under the value;
- to `metric`: `trend` (points, drawn as a sparkline) and `action` (the metric opens something:
  a dashboard tile you can press);
- to a `list`'s `item`: `tone`, drawn as a state dot;
- the text style `eyebrow`, a small upper-case label.

A `metric`'s bar carries severity, not identity: it is neutral until its `tone` is `warn` or
`danger`, so a bar never looks critical just because the accent is red.

A **chart**'s `series` is a list of up to 4 `{label, points}`. `points` binds to an array of
`[time, value]` or `[time, value, peak]` (epoch seconds), the shape a history route returns.
`from`, `to` and `resolution` (seconds per point) place them on a time axis: a stretch with no
points is drawn as a gap, never bridged. `format` and `unit` format the values, `max` fixes the
top of the axis (otherwise one is rounded up from the values, in the format's own steps), and
`empty` is what an empty chart says. Every chart offers its values as a table too. A `bars`
chart draws one series of plain numbers (`[12, 40, 7]`) against `max`, such as per-core usage.

A **table**'s `columns` are up to 10 `{label, value, format, unit, align, tone, max}`, where
`value`, `tone` and `max` bind inside each row (`$.` is the row). `align` is `start` or `end`.
A column with a `tone` shows a state dot beside its value; one with a `max` shows a bar. Mission
Control draws a table; the Android app draws each row as a small card - the first column as
its title, the others as labelled values - because a phone is one column wide.

Every block may also have:

- `id`;
- `visible`: a binding; the block shows only when it's truthy, meaning not `null`, `false`, `0`,
  `""` or an empty list;
- `developer: true`: shown only in Developer Mode, which is a display preference, never a
  permission;
- `requires: {"client": [names]}` (1.2, contract change 14): the block is left out by a client
  that lacks any of these client capabilities, as Developer Mode leaves out a developer block.
  It is for a control that does something only some clients carry out (a player setting one
  client's audio host does not apply), so a page never offers what has no effect. The names
  are reserved ones (`vocabulary.json`); a Satellite capability is not accepted here;
- `required: true`: see [Versions](#versions-and-negotiation).

`tone` is `neutral`, `ok`, `warn` or `danger`, or a binding to one. `icon` names come from
the shared icon set in `vocabulary.json` (Feather glyph names), which both clients draw
natively, or, from 1.2, from the Satellite's own icons (below).

### A Satellite's own icons

From 1.2 (contract change 5), a Satellite may ship icons of its own beside the shared set. It
declares them in its `satellite.toml`, each with the shared icon that stands for it when its
file is refused, and puts each in `icons/<name>.svg`:

```toml
icon = "logo"          # the Satellite's own icon, one of [icons]

[icons]
logo = "image"
albums = "folder"
```

- **Only the Engine reads the SVG** (`engine/starcore/icons.py`). It accepts a strict subset,
  the one Feather icons use: at most 8 KiB, no DOCTYPE or entity, a `0 0 24 24` view box,
  `fill="none"`, `stroke="currentColor"`, a stroke width from 0.5 to 3, and only `svg`, `g`,
  `path`, `line`, `polyline`, `polygon`, `circle`, `ellipse` and `rect` with their geometry
  (`title` and `desc` are ignored). No script, style, link, transform, colour, text or foreign
  element. A refused file is reported at load and keeps its fallback.
- **It turns each shape into path data** of absolute `M`, `L`, `C` and `Z` only (arcs and
  quadratic curves become cubic ones), at most 32 per icon, and serves
  `{fallback, stroke, paths}` per name, or `{fallback}` alone for a refused file.
- **The served document carries them** as `icons`, added by the Engine; a `ui.json` may not
  write `icons` itself, so the document's revision changes with an icon file. `GET
  /api/satellites` gives each Satellite the same `icons` and its `icon`.
- **A document names them** wherever it names a shared icon (navigation, list items, tiles,
  quick and viewer actions, widgets), also through a binding. An own name is lower case,
  `[a-z][a-z0-9-]`, at most 32 characters, and never a shared icon's name, so a name means one
  icon everywhere.
- **Clients never parse an SVG.** They check the paths against that grammar, then stroke them
  in their own colour with round caps and joins, scaled from the 24-unit box: Mission Control
  builds the `<path>` nodes (`ui/icons.js`), the app a native view (`StarCoreGlyph`,
  `mobile/src/components/Glyph.tsx`). So an own icon is single colour and takes the client's
  tokens like a shared one. A client that can't draw one draws its fallback.

There is deliberately no layout language: no arbitrary nesting, styles, colours or sizes.
Blocks look like the rest of StarCore on each platform because each client draws them.

## Media: image and media-list

Both arrived in 1.2. They show images from the Satellite's **own** routes, so any Satellite can
use them without the client knowing what the images are.

```json
{"type": "image", "src": "covers/{$.id}?size=600", "alt": "$.title", "caption": "$.title", "size": "large"}
{"type": "media-list", "items": "$.entries", "size": "medium",
 "item": {"title": "$.title", "subtitle": "$.added", "meta": "$.size", "image": "thumbs/{$.id}",
          "format": {"subtitle": "relative", "meta": "bytes"}},
 "action": {"navigate": "entry", "params": {"id": "$.id"}}}
```

- **`src`** and a row's **`image`** are route templates with the same rules as an action's
  `route`: relative to the Satellite, every `{binding}` URL-encoded, never another Satellite or
  a Core endpoint. The client loads the image with its own session (the browser's cookie, the
  app's bearer header), so a Satellite needs nothing more than an authenticated route that
  answers with the image.
- **`size`**: `small` (48 px), `medium` (96, the default), `large` (240) or `full` (the
  available width) for an image. For a media-list's thumbnails: `small` (40, the default),
  `medium` (56), `large` (72) or `full` (96).
- **`shape`**: `square` (the default), `round`, or `wide` (16:9). Corners follow StarCore's
  rounded surfaces; `round` is a circle.
- **`fit`** (image only): `cover` (the default) fills the frame, `contain` shows all of it.
- While an image loads, its frame shows a quiet placeholder; it fades in once loaded (no motion
  with reduced motion on). An image that can't be loaded, or a route that isn't the Satellite's
  own, shows the image glyph in its place. Images load lazily on the web.
- A media-list row takes the block's `action`, any action (`navigate`, a route, `play`), with
  the row as `$.`, like a `list`. `meta` is a short piece of text at the end of the row.
- What a media-grid has, a media-list has too (change 7), so a list of tracks needs no client
  code:
  - `key` identifies a row across refreshes and pages; `group` puts consecutive rows with the
    same value under one heading (an album's discs), formatted by `format.group`;
  - `more` pages the list, by [the list's rule](#paging-a-list);
  - `quick`: up to 2 `{label, icon, action, visible, style}` at the row's end, the first whose
    `visible` holds drawn as a small icon button; a `primary` one is drawn active, so a pair is
    a toggle (a heart: "Add to Liked Songs" while `$.not_liked`, "Remove" while `$.liked`);
  - `menu`: see [Row and tile menus](#row-and-tile-menus);
  - `item.audio`, a binding to a track id, marks the row as one of the document Satellite's own
    `audio.library` tracks: the row of the track the client's audio host is playing from that
    Satellite is marked (the equaliser bars).
- **`reorder`** (change 8): `{route, body?}`, so the person can move the rows of the list. The
  route gets `$value` = `{from, to}` (indexes in the list, `to` the row's final place), with
  the moved row as `$.`; a JSON POST, `body` resolved as an action's.

  ```json
  {"type": "media-list", "items": "$.tracks", "item": {"title": "$.title", "key": "$.entry_id"},
   "reorder": {"route": "playlists/{$page.id}/move", "body": {"entry": "$.entry_id", "to": "$value.to"}}}
  ```

  - The rows move at once; if the route fails they move back (and the page is read again).
    There is no `then`: the list already shows what the route was asked to do.
  - It needs `item.key`, and a whole list: not with `more` or `group`.
  - The web draws a handle at each row's start, dragged with the pointer, and moves the focused
    row with Alt+ArrowUp and Alt+ArrowDown. Android drags a row by its handle at once, with no
    long press (that opens the row's menu), and gives the handle the accessibility actions
    Move up and Move down.

### Row and tile menus

A media-list's rows and a media-grid's tiles take a `menu` (change 7): up to 10
`{label, icon, action, visible, style}`, with the row or tile as `$.`.

```json
{"type": "media-list", "items": "$.tracks",
 "item": {"title": "$.title", "subtitle": "$.line", "key": "$.id", "audio": "$.id"},
 "action": {"play": {"tracks": "$page.tracks", "start": "$.id"}},
 "quick": [{"label": "Like", "icon": "heart", "visible": "$.not_liked",
            "action": {"route": "favorites", "body": {"id": "$.id", "liked": true}, "then": "update"}},
           {"label": "Unlike", "icon": "heart", "style": "primary", "visible": "$.liked",
            "action": {"route": "favorites", "body": {"id": "$.id", "liked": false}, "then": "update"}}],
 "menu": [{"label": "Play next", "icon": "play", "action": {"play": {"tracks": ["$"], "queue": "next"}}},
          {"label": "Go to album", "visible": "$.album_id", "action": {"navigate": "album", "params": {"id": "$.album_id"}}}]}
```

- The web opens it from a More button at the row's end, a right-click, the context-menu key or
  Shift+F10; Android from a More button or a long press, as a bottom sheet. Choosing an entry
  closes the menu and runs it on that row.
- An entry whose `visible` doesn't hold is left out, and so is one the client can't run there
  (a `share` the device can't do, an `own` action without the Satellite's own interface). A
  menu left empty hides its button.
- **`then: "update"`**, only in a row's or tile's `quick` and `menu`: the answer's `item`
  object is merged into that row, which is drawn again in place - no reload, so a long list
  keeps its pages and its scroll position. A heart answers `{"item": {"liked": true,
  "not_liked": false}}`. An answer without an `item` object changes nothing.
- `size`, `shape` and `fit` are fixed words, never bindings, so the layout is known before any
  data arrives.

## Media gallery: media-grid

1.2. A grid of images and videos from the Satellite's own routes, for a photo library, a folder
of pictures, album covers or anything else that is mostly pictures. It knows nothing about the
collection: the document says where each picture comes from and what can be done with it.

```json
{"type": "media-grid", "items": "$.items", "size": "medium", "empty": "No photos yet.",
 "item": {"image": "thumbnails/{$.id}", "key": "$.id", "kind": "$.kind", "duration": "$.seconds",
          "group": "$.month", "title": "$.name", "subtitle": "$.taken", "format": {"subtitle": "date"}},
 "viewer": {"image": "originals/{$.id}", "video": "originals/{$.id}", "title": "$.name", "subtitle": "$.date",
            "fields": [{"label": "Size", "value": "$.bytes", "format": "bytes"}],
            "actions": [{"label": "Favorite", "icon": "heart", "visible": "$.can_favorite",
                         "action": {"route": "favorites", "body": {"id": "$.id"}, "then": "refresh"}}]},
 "selection": {"actions": [{"label": "Delete", "icon": "trash-2", "style": "danger",
                            "action": {"route": "items/{$.id}/delete", "confirm": "Delete them?", "then": "refresh"}}]}}
```

- **`item`**: `image` (required) is the tile's thumbnail, a route template like an `image`'s
  `src`. `key` identifies an item across refreshes (its position otherwise). `kind` is
  `image` or `video` (or a binding to one): a video's tile carries a play badge and its
  `duration` (seconds). Consecutive items with the same `group` (text, or a value formatted by
  `format.group`) sit under one heading. `title` and `subtitle` show under the tile when given.
  `icon` (a name from the shared set, or a binding to one) is drawn in place of the image glyph
  when the item has no image - a folder that holds nothing to show, a lock.
- **Tiles open the `viewer`, or run `action`** (any action, the tile as `$.`), not both.
  When the action depends on the item, **`open`** replaces `action`: up to 4
  `{action, visible}` entries, and a tile runs the first whose `visible` holds (an entry
  without one always does). An entry a client can't run there is skipped - an `own` action
  without the Satellite's own interface - and a tile left with none doesn't open. Photos uses it
  for its albums: a Satellite it hosts is a tile that opens through the `section` action, every
  other tile its album.

  ```json
  {"type": "media-grid", "items": "$.albums",
   "item": {"image": "thumbnails/{$.cover}", "key": "$.id", "title": "$.title", "icon": "$.icon"},
   "open": [{"visible": "$.section", "action": {"section": "$.section"}},
            {"action": {"navigate": "album", "params": {"id": "$.id"}}}]}
  ```
- **`viewer`**: full screen, over everything. It shows `image` (the tile's own when absent), or
  plays `video` in place for a video, with the client's own player controls; on Android only
  the item on screen has a player. `title`, `subtitle`, up to 12 `fields` (`{label, value,
  format, unit, href}`, shown under Details, empty ones left out) and up to 8 `actions`
  (`{label, action, icon, style, visible}`) on the item shown. A field's `href` (1.2, contract
  change 15) makes its value a link that opens in the browser: a template that starts with
  `https://` (or `http://`), a host and `/` before any binding, its bindings URL-encoded, so a
  value can never change where it leads. The Engine refuses it in a protected document, and the
  offline check ignores what only a link binds. A field's `action` (1.2, change 18), a
  `locate` and nothing else, never beside an `href`, makes its value a link that shows that
  path's folder: the viewer closes and the folder's page opens, as a `locate` button's does
  (`{"label": "Folder", "value": "$.folder", "action": {"locate": "$.folder"}}`). Left and right (arrow keys on
  the web, a swipe on Android and on a touch screen's browser) move between items; Escape or
  Back closes it. A web swipe is one finger, over 40 px and well wider than tall, and a swipe
  that starts on a video stays the player's. After an action's
  `refresh`, the viewer stays on its item, or shows the next one when the item is gone. On
  Android an image pinches to zoom (up to 5x) and, zoomed, pans with one finger; a double tap
  zooms in or back out. The swipe between items waits from the moment a second finger touches
  the image (so a sideways pinch is never taken for a swipe) and while it is zoomed, and an item
  is back to its own size when it leaves the screen. Videos keep their player.
- **Video versions** (change 21): a `viewer` with a `video` may declare
  `"versions": {"items": "$.versions", "video": "versions/{$.id}/{$value}"}`, lighter copies of
  that video for a connection the original is too heavy for. `items` is a binding to the shown
  item's list, in the order offered, of `{name, label, short, ready}`: `name` is what the route
  takes, `label` what is shown, `short` the picture's short side in pixels, `ready` false while
  the provider is still preparing it. `video` is the route of the version chosen, whose `name`
  is `$value`; both keys are required and the viewer's own `video` stays the original. For a
  video whose list isn't empty, the viewer shows a pill reading the choice ("Auto · 720p",
  "Original", "480p") that opens **Auto**, **Original** and each version (one being prepared is
  shown but can't be chosen). The choice is kept on the device, Auto by default. Auto plays the
  original, or on a metered connection (on Android the network's own flag, so a VPN over
  mobile data and a hotspot count; on the web a cellular connection or one asking to save
  data) the first version ready. A chosen version that isn't ready, or that this video lacks,
  gives way to the nearest lighter one ready, then to the original, never to a heavier one. A
  switch keeps the position and whether it was playing. A source that fails gives way once to
  the other kind (a version to the original, the original to a version ready) before "This
  video can't be played here." The rule is `contracts/ui/fixtures/versions.json`
  (`pickVersion`, `afterError`), checked on both clients. A viewer without `versions`, and an
  item with an empty list, show no control.
- **`quick`**: up to 2 entries shaped like the viewer's actions, each with an `icon`; a tile
  shows the first whose `visible` holds as a small round button in its corner, apart from
  opening the tile. A `primary` one is drawn active (filled, in the accent), so a pair makes a
  toggle - Photos' heart: "Favorite" while `$.can_favorite`, "Unfavorite" while `$.favorite`.
  On the web it shows on hover or focus, always while active and always on a touch screen; on
  Android always. It hides while selecting and in the media picker; no secure action here.
- **`selection`**: up to 4 `actions`. "Select" (or a long press on Android, or Shift-click on
  the web) starts a selection; the bar shows the count, "Select all" (every item loaded so far)
  and the actions. An action's `visible` is read against the page (`$.editable`, say), since
  it acts on many items. An action runs once per selected item with that item as `$.`; its
  `confirm` is asked once, its `then` applies once at the end, and a count of failures is shown
  if any.
- **`layout`** (change 7): `grid` (the default) or `row`, one row of tiles that scrolls
  sideways (a shelf), at the grid's `size`, with no paging, density control or selection.
  Android draws a horizontal list that snaps to its tiles; the web a scroll-snapping row with
  Previous and Next buttons. A shelf's tiles take `quick` and `menu` as a grid's.
- **`size`**: `small`, `medium` (the default), `large`, or `full` (one per row): the width
  a tile aims for. Each client fits as many columns as that width allows (3 on a typical phone
  at `medium`), so the grid follows the screen. **`shape`**: `square` (default), `wide` (16:9),
  `round`, or `natural` (change 20, below).
- **Natural rows** (change 20): with `"shape": "natural"` (a media-grid's only, not with
  `layout: row`) the grid draws justified rows. `item.ratio` binds each picture's width
  divided by its height, as displayed; absent, not a number or not positive is 1, and the client
  clamps it to 0.5 - 2.4 (`media_grid_ratio`), drawing the picture with cover, so nothing is
  ever distorted. The width a tile aims for (`size`, or the person's own size) becomes the
  height `H` a row aims for (on Android, the tile width the chosen column count gives). Within a
  group, with `W` the width and `g` the gap, a row of ratios `r1..rn` is
  `h = (W - g(n - 1)) / (r1 + ... + rn)` tall: items are added while `h > H`, and the item that
  brings `h` to `H` or below closes the row with it or without it, whichever is closer to `H` by
  ratio. A group's last row that does not reach the width is drawn at `H`, left-aligned. Tile
  widths are `h * r`, the last tile of a full row taking the rounding remainder. With
  `size: full`, every item is its own row. A group's items put above the page a run began at
  (`more.previous`) are laid upward from that page, the same way on their reversed order, so the
  short row is at their top and a page put above never moves the rows below it. Both clients
  compute rows with one function, checked against `contracts/ui/fixtures/justified.json`
  (`rows` and `around`). Everything else of a tile is unchanged.
- **The person's own size**: `size` is where a grid starts. The person can change it - a pinch
  on Android (two columns up to as many as fit at 48 dp, at most 12), a small, medium and large
  pill beside "Select" on the web - and the client remembers it per server, Satellite and grid
  (its `id`). Only the tiles' width changes: what is loaded, the selection and paging stay, and
  the item at the top of the screen stays there. A `full` grid and the media picker keep their
  size. Nothing reaches the Satellite, and a document needs nothing new for it.
- **Loading**: tiles are revealed 60 at a time; the next 60 come as the end of the grid comes
  near. Thumbnails load lazily (the web) or downsampled (Android), each with the placeholder and
  image glyph of `image`.
- **Paging** (`more`, optional): `{"route": "items?limit=120&cursor={$value}", "cursor": "$.next"}`.
  The page's data holds the first page and, at `cursor`, the provider's cursor for the next
  (null at the end). When the grid nears its end, the client calls `route` with that cursor as
  `$value`; the answer has the same shape as the page data, so `items` and `cursor` read it the
  same way. The provider owns the cursor - the client only passes it back - so a provider can
  page by position, by key or however it likes. The client:
  - loads one page at a time, and drops a page that arrives after the page data changed (a new
    filter, a refresh), so results never mix;
  - never shows an item twice, even if a provider's pages overlap;
  - shows "Loading…" while a page is on its way, and an error with "Try again" when one fails;
  - after a refresh of the same collection (an action's `then: refresh`), reloads as many pages
    as were loaded, so the grid, its scroll position and its selection stay where they were;
  - keeps a selection across pages - an action on the selection runs on every selected item,
    loaded on whichever page - and the viewer moves into the next page past the last item.
  A grid without `more` shows what its page data holds, as before.
- **The page before** (change 20): a media-grid's `more` may also take `previous`, a binding
  read like `cursor`, on the page data and on every page answer: the provider's cursor for the
  page before this one (null at the collection's start). When the first loaded item comes near
  the top of the screen, the client calls `route` with it and puts the answer before the run;
  what is on screen does not move. One page at a time in each direction, a page that arrives
  after the page data changed is dropped, an item is never shown twice (by `item.key`), with
  "Loading" and "Try again" as for `cursor`; the viewer moves into the page before past the
  first loaded item. A page before that brings nothing new ends the loading before.
- **Timeline bar** (change 20): `"timeline": {"stops": "$.timeline", "at": "$.stop"}`, on a grid
  with `more.previous` and `item.key`. `stops` binds a list, in the collection's order, of at
  most 600 (`timeline_stops`) `{label, cursor, mark}`: `label` is what the bar names, `cursor`
  what `route` takes to answer the page that *starts* at the stop (null: the page data starts
  there), and consecutive stops with the same `mark` (optional text, a year) form one stretch,
  named once. `at` binds, on each item, the label of its stop. When the grid is the page's main
  content and has at least two stops, the client draws a bar on its right edge where every stop
  takes the same share. The thumb sits at the stop of the item at the top of the screen (an item
  whose `at` names no stop leaves it where it is); the bar appears on scroll (and hover or focus
  on the web) and leaves about 1.5 s later, without a fade under reduced motion. Dragging it, or
  pressing it, shows the stop's label and the marks (each at least 28 px below the last). When
  the stop's first item is known to be loaded - it follows a loaded item of another stop, or
  opens a run that began at that stop or at the collection's start - the grid scrolls to it,
  live during a drag; otherwise, on release or after 250 ms without movement, the client
  replaces the run with the page at the stop's cursor and shows it from the top, then pages
  both ways from there. A slider for assistive technology: on the web `role="slider"` with
  the label as its value text, Up and Down one stop, Page Up and Page Down one mark, Home and
  End; on Android an adjustable element. Android hides the list's own scroll indicator under the
  bar and ends the bar above the floating player. A selection survives a jump ("Select all" is
  still every item loaded); after a refresh the grid reloads from the page that held the item at
  the top of the screen, or the next one when it is gone. Offline, a jump to a page that is not
  kept fails with the usual error. The stops are checked against
  `contracts/ui/fixtures/timeline.json` on both clients.
- **Many items**: on Android a media-grid that is a page's main content becomes the page's
  own virtualized list: only rows near the screen are mounted, so memory stays flat however
  far the person scrolls (blocks above and below it scroll with it). On the web the grid is
  drawn in chunks of 60 tiles that the browser neither lays out nor paints while off screen;
  tiles already loaded stay in the page.
- Images and videos load with the client's own session, as for `image`. A route outside the
  Satellite loads nothing and shows the image glyph.

### Paging a list

A `list` and a `media-list` take the same `more` as a media-grid (1.2): `{"route": "...&cursor={$value}",
"cursor": "$.next"}`, and `items` must be bound to the page's data. The page's data holds the
first page; near the end of the list (or with "Show more"), the client calls `route` with the
cursor and appends the rows of the answer, which has the page data's shape. As for a grid, the
client loads one page at a time, drops a page that arrives after the page data changed, never
shows a row twice, shows "Loading…" or an error with "Try again", and keeps the loaded pages
across a refresh of the same collection. Several lists on a page page independently, each
with its own cursor (a folder's folders, then its files). On Android a page with a paged list
among its own blocks becomes one virtualized list - its blocks, and each list's rows one by
one - so only the lines near the screen are mounted however many rows have loaded, and each
list loads its next page as its own end nears the screen, as on the web. A paged list inside a
card stays in the page's own scrolling. A provider still keeps its pages small (a few hundred
rows), as each is one request.

### An actions row

`actions` (1.2, change 11) puts a page's actions on one line, as a header row: going up,
uploading, creating, managing. It holds only `button` and `dropdown` blocks, at most 8
(`row_actions`), and wraps where the screen is narrow; a row none of whose actions is shown is
not drawn. An action that needs no input is a `button`. One that needs a field or a choice
first is a `dropdown`: a button with a caret that opens a panel under the row, holding any
blocks but another `actions` row or `dropdown` (a form, a confirmation button, a short text).

```json
{"type": "actions", "blocks": [
  {"type": "button", "label": "Up", "visible": "$.parent", "action": {"navigate": "folder", "params": {"path": "$.parent"}}},
  {"type": "dropdown", "label": "New folder", "blocks": [
    {"type": "form", "fields": [{"key": "name", "label": "Name", "kind": "text", "required": true}],
     "submit": {"label": "Create folder", "action": {"route": "mkdir", "body": {"name": "$form.name"}, "then": "refresh"}}}
  ]}
]}
```

Both clients open one panel at a time. Pressing its button again closes it, and so does an
action inside it that succeeded; one that failed leaves it open with its error. Mission Control
draws the panel as a floating card under its button, focuses its first field, and also closes
it on Escape or a press outside it; the panel stays open across a refresh of the page. Android
draws it as a card under the row, in the page's own scrolling. The button carries the
expanded state for assistive technology on both.

### Opens with

`openers` (1.2, change 16) is the line of Satellites that open a file:

```json
{"type": "openers", "path": "$.path", "label": "Opens with"}
```

```toml
[provides."files.open"]
version = 1
operations = { open = "open" }
types = ["image", "video"]
label = "Pictures"
```

The client takes the extension at the end of `path` and keeps the enabled `files.open`
providers of the catalog whose `extensions`, or else their `types`' lists in the vocabulary's
`file_kinds`, hold it. It draws `label` (the client's "Opens with" without one), then one pill
per provider, named by its `label` or else its Satellite's name. None, and the block is not
drawn. A pill runs that provider's `open` with `{"path": ...}` and opens the page it answers, as
`locate` does (see "Actions"). A `404` is a notice. The block is never in a protected document:
a locked file's path goes to no other Satellite.

### Transfers

A document with `"transfers": true` (1.2, change 19) asks for the client capability
`device.transfers`: its `download` (with `open` too) and `share` actions and its `upload`
files go through the client's own queue, one at a time in the order asked, instead of straight
to the device. A round button with a download icon at the top right of the Satellite's screen
(Mission Control's `#topbar-extras`, the app's `TopBarSlot`) opens the list, for this Satellite
only: what runs and what waits with its progress, then the last finished ones. A running or
waiting transfer can be cancelled; a failed or cancelled one can be tried again, as it was
first asked for, a conflict asked again. The button takes the accent and a count while
something is in progress. Nothing on the screen comes from the document, which says only
`true`.

- **Mission Control** streams a download to a file the person picks when they click (the
  File System Access API); a browser without it hands the file to its own download, listed as
  "Handed to the browser". A share runs at once, beside the queue, since the browser's share
  sheet needs the click. Open in a new tab is not listed. Leaving the page while something runs
  asks first.
- **The Android app** runs each one in its files module and shows it in a system notification
  with a progress bar, held by a dataSync foreground service so it goes on with the app in the
  background; the notification becomes what happened (done, or what failed) once the last one
  ends, and goes when every one was cancelled. The notification permission is asked at the
  first one (Android 13+).
- A document without it, and every protected one (the Locked Folder's), keeps the untracked
  path: no list, no notification, nothing of its files kept in one.

## Going back to a page

Both clients (no contract change): going back to a page restores where the person was - its
scroll position and the pages of each paged list already loaded - so returning from an album
lands on the same row of a long list. Mission Control keeps them per history entry; Android per
screen in its stack.

## Search and map

Both arrived in 1.2, for a Satellite whose data has text to look through or places to show.

```json
"find": {
  "state": {"q": "", "kind": "all"},
  "source": {"route": "search?q={$state.q}&kind={$state.kind}"},
  "blocks": [
    {"type": "search", "key": "q", "label": "Search", "placeholder": "Names, cameras, dates"},
    {"type": "choice", "key": "kind", "options": [{"value": "all", "label": "All"}, {"value": "video", "label": "Videos"}]},
    {"type": "media-grid", "items": "$.items", "item": {"image": "thumbs/{$.id}", "key": "$.id"}, "viewer": {}}
  ]
}
{"type": "map", "items": "$.items", "empty": "Nothing has a location yet.",
 "item": {"lat": "$.lat", "lon": "$.lon", "key": "$.id", "image": "thumbs/{$.id}", "title": "$.name", "kind": "$.kind"},
 "viewer": {"image": "full/{$.id}", "title": "$.name"}}
```

**`search`** is a search field bound to one of the page's `state` keys, like a `choice`. A
moment (300 ms) after the person stops typing, or at once on Enter, it sets the key to the
trimmed text, and every route templated with `$state.<key>` loads again. The Satellite does
the searching, so it decides what matches, and the results are ordinary blocks (`media-grid`,
`media-list`, `list`). Filters are `choice` blocks on other state keys. The field keeps its
focus, text and caret while the results reload, on both clients.

**`map`** places items on an interactive map:

- `item.lat` and `item.lon` (degrees) are required. An item without a valid pair is left out.
  `key`, `image` (a route template, as for `media-grid`), `title` and `kind` describe a marker.
- Markers group into clusters on a grid about 64 px wide on screen, so thousands of items stay
  a handful of markers, and clusters separate as the map zooms in. A cluster shows its count.
- A marker opens the shared viewer on its items (`viewer`, the same keys as a `media-grid`'s)
  or runs `action` on a single item - not both. On the web a cluster first shows up to 12
  thumbnails in a popup; on Android it opens the viewer on its items.
- The map fits its items when they change, and never asks for the device's location.
- With no located items it shows `empty`.
- **Viewport** (`viewport`, optional): `{"route": "located?bbox={$value.bbox}&zoom={$value.zoom}"}`
  makes the map load what is on screen, a moment after it stops moving: `$value.bbox` is
  `south,west,north,east` and `$value.zoom` the zoom level. The answer has the page data's shape;
  its items may be the provider's own clusters, with `item.count` above 1 and `item.bounds`
  (`[south, west, north, east]`): a cluster shows its count and a tap zooms into its bounds. The
  page data then needs no items, only `bounds` (the block's `bounds` binding) for the map to fit
  first, so a map of any number of items stays a bounded answer. A late answer is dropped, and a
  failed one keeps what is shown with "Try again".
- **Cluster preview** (`viewport.preview`, optional, 1.2, contract change 15): a route like
  `located?bbox={$value.bbox}&preview=12`, where `$value.bbox` is a provider cluster's bounds.
  Its answer has the page data's shape, with the cluster's newest items one by one. On the web a
  tap on the cluster shows them in its popup with "Zoom in"; on Android the map zooms into the
  cluster and the viewer opens on them. Without it, or if it fails, a tap only zooms in.
- Each client draws with the map it already had: Mission Control with Leaflet and
  OpenStreetMap tiles (loaded only when a map is shown), the Android app with
  react-native-maps, which needs a Google Maps key in `android/gradle.properties` to draw
  tiles and markers. No new map service or key comes with the block.

## Bindings

Any text, value or action body can be a binding instead of a literal:

| Binding | Resolves to |
|---|---|
| `$.a.b` | `a.b` in the current data: the page's data, or the row inside a list's `item` |
| `$` | the current data itself |
| `$page.a` | the page's data, also from inside a list row |
| `$params.id` | a page param |
| `$value` | a control's new value (toggle, slider, file browser); a grid's or a list's cursor in `more.route` |
| `$value.a` | 1.2: `a` inside a value that is an object - a map's `$value.bbox` and `$value.zoom` |
| `$form.key` | a form field, inside its submit action |
| `$state.key` | 1.1: the page's own state (see `state` above) |
| `$sources.name.a` | 1.1: `a` in a named source's data |
| `$$text` | the literal string `$text` |

Numeric segments index arrays: `$.rows.0.id`. A missing value resolves to `null`, which
displays as "—". **There is no expression language**: no operators, conditions or string
building. A Satellite returns what it wants shown. For example, Showcase returns both
`enabled` and `disabled` so that one block can be `visible` for each.

### Repeatable rows

A form field of kind `rows` (1.2) holds a list the person adds to and removes from, such as a
list of folders with a name each:

```json
{"key": "folders", "label": "Folders", "kind": "rows", "add": "Add a folder", "required": true,
 "value": "$.folders",
 "fields": [{"key": "path", "label": "Path", "kind": "text", "required": true},
            {"key": "name", "label": "Name", "kind": "text"}]}
```

- **`fields`** are one row's inputs, at most 6, of the other kinds: a row never holds rows.
- **`add`** labels the button that adds an empty row; each row has its own Remove.
- **`value`** binds the rows the form starts with: a list of objects, copied, so editing a row
  never touches the page's data.
- **The submit** sends them under the field's key as a list of objects, each with every input
  of the row. It is refused before anything is sent when `required` and there is no row, or
  when a row leaves a required input empty ("Folders, row 2: Path is required.").

The rules are `mission_control/ui/forms.js` and `mobile/src/satellites/ui/forms.ts`.

## Actions

```json
{"route": "items/{$params.id}/delete", "method": "POST", "confirm": "Delete this item?", "then": "back"}
{"route": "settings", "body": {"level": "$value"}, "then": "refresh"}
{"navigate": "item", "params": {"id": "$.id"}}
```

- **`route`** is a template: each `{binding}` is replaced by its URL-encoded value, so a value
  can never add a path segment. Every character but `A-Z a-z 0-9 - _ . ~` is encoded, `! ' ( ) *`
  included (which `encodeURIComponent` alone leaves as they are), so a name such as
  `photo (1).jpg` still makes a safe route. The result is always relative to the Satellite's own
  `/api/satellites/<name>/`, and must stay there:
  - no leading `/`, scheme, `..`, `.` or empty segment;
  - none of the Core's own segments (`assets`, `enable`, `disable`, `reload`, `ui`);
  - only URL-safe characters.

  A document can't reach another Satellite or a Core endpoint such as shutdown.
- **`method`** is `POST` (the default, with `body` as JSON) or `GET`.
- **`body`** can contain bindings; a form's submit action without a `body` sends the form's
  values.
- **`confirm`** asks first: a native dialog on Android, the browser's own on the web.
- **`then`** says what happens after a successful request:
  - `refresh` reloads the page data;
  - `back` closes a detail page;
  - `update` (change 7), from a row's or a tile's `quick` or `menu` only, merges the answer's
    `item` into that row (see [Row and tile menus](#row-and-tile-menus));
  - `{navigate, params}` opens a page, where `$.` refers to the action's **response**, which is
    how "add an item, then open it" works.
- **`reloads`** (1.2, change 9), on a route or `choose` action: a capability the client keeps
  state from (`reloadable_capabilities` in `vocabulary.json`, so far `audio.session`), which the
  document's own Satellite provides. Once the request succeeded the client reads that state
  again, so a like on a page shows in the player at once. It doesn't tell the pages that
  `follows` it: the page that acted refreshes through its own `then`.
- **`navigate`** on its own is a navigation-only action.
- **`play`** (1.2), on its own: `{"play": {"search": "$.query"}}` asks the client to play what
  the catalog's `audio.library` provider finds for `search` (text or a binding), through the
  client's own audio host. It reaches no route, so it can't reach anything the provider doesn't
  already offer. A document that uses it declares
  `"requires": {"client": ["media.audio"], "capabilities": ["audio.library"]}`: a client without
  an audio host, or a server without an audio library, then says so instead of opening it. When
  nothing is found, the client says so as a notice. See [Audio playback](media-audio.md).

  A document can also play its **own Satellite's tracks**, with exactly one of:

  - `tracks`: a binding to a list of tracks in the data (`"$.tracks"`, `"$page.tracks"` from a
    row), or a list of up to 50 bindings to single tracks (`["$"]` for a row's own track);
  - `route`: a GET of one of the Satellite's own routes (a template, as an action's `route`)
    whose answer has `tracks`, for a list the page doesn't hold (a radio station).

  and optionally:

  - `start`: a binding to the id of the track to begin with (a row's `"$.id"`); the first
    track when absent or not in the list;
  - `shuffle: true`: shuffled, from any track, turning shuffle on (not with `start`);
  - `queue`: `next` (after the current track) or `end` (at the end of the queue) adds them
    instead of replacing the queue (not with `start` or `shuffle`);
  - `context`: text or a binding, at most 80 characters, what the player says it plays from
    (`"album:<id>"`); the Satellite's answers carry it, as there is no string building. With
    `route` and no `context`, the answer's own `context` is used (a radio station's
    `"radio:album-<id>"`).

  ```json
  {"type": "button", "label": "Shuffle", "action": {"play": {"tracks": "$.tracks", "shuffle": true, "context": "$.context"}}}
  {"type": "media-list", "items": "$.tracks", "item": {"title": "$.title"},
   "action": {"play": {"tracks": "$page.tracks", "start": "$.id", "context": "$page.context"}}}
  {"type": "button", "label": "Radio", "action": {"play": {"route": "radio/album/{$.id}"}}}
  ```

  Only the tracks of the document's own Satellite play, and only while it is the catalog's
  `audio.library` provider: the Engine refuses a document using `tracks` or `route` from a
  Satellite that doesn't provide `audio.library`, and a client whose audio host plays from
  another provider says so instead of playing. The host takes each track's `id` (dropping
  missing ones) and resolves its stream through the provider, never from a URL in the data. It
  plays one list, so it isn't allowed in a selection; a row's or a tile's `quick` and `menu`
  may use it (change 7).
  - A long list is never sent whole: a `route` may answer a page, `{tracks, count, cursor}`.
    The host queues the first page and asks for the next (`cursor=`) when about 25 tracks are
    left. With `shuffle`, it keeps only `count` and asks for the positions it draws
    (`positions=` up to 50, a partial Fisher-Yates over the indexes), so shuffling 10,000
    tracks costs a page, not the list. A row of a paged list plays the list from itself with
    `from=` (its position): the answer counts from there. The Satellite owns these parameters'
    meaning; the host only passes them back.
- **`offline`** (1.2, change 10), on its own: `{"offline": {"tracks": "$.tracks"}}` keeps those
  tracks of the document's own Satellite on the device, through the client's own downloads,
  at the listener's download quality, network rule and storage limit.
  - Exactly one of `tracks` (a binding to a list, or a list of up to 50 bindings, `["$"]` for a
    row's own track) or `route` (a GET of one of the Satellite's own routes answering `tracks`,
    whose `cursor` pages the client follows, up to 2,000 tracks), as `play`'s. Nothing else: no
    path, URL, quality or storage setting.
  - The document's Satellite must provide `audio.library` (checked at load), and the client
    keeps only the tracks of its own audio host's provider.
  - The control's label and state are the client's, whatever the document's `label`:
    Download, Downloading 3 of 12, Downloaded; pressed when everything is kept, it asks, then
    removes them. A menu entry says Download, Downloading… or Remove download. A `route`'s
    tracks are known only once pressed, so until then its button says Download.
  - A row with `item.audio` shows a mark when its track is kept.
  - Needs the client capability `media.audio-offline`: the app's. Mission Control keeps
    nothing and hides the control, and says so as a notice if it runs from elsewhere.
  - Not in a selection, nor in the player's `audio.menu`; a row's or a tile's `menu` and
    `quick` may use it.
- **`pick`** (1.2), with a `route`: the person chooses media through the client's own media
  picker, then the route runs with what was chosen as `$value`.

  ```json
  {"pick": {"capability": "media.gallery", "kinds": ["image"], "multiple": true, "title": "Add pictures"},
   "route": "pins", "body": {"items": "$value"}, "then": "refresh"}
  ```

  - `capability` is the Satellite capability to choose from; `media.gallery` is the only one
    so far. The picker lists from whichever Satellite the catalog says provides it, with the
    client's own session, so the document never names a Satellite.
  - `kinds` (`image`, `video`; both by default) limits what is offered; `multiple` (default
    `false`) allows more than one; `title` heads the picker.
  - `$value` is always a list of **references**, never paths:
    `[{"provider": "Photo", "capability": "media.gallery", "id": "...", "kind": "image"}]`.
    The receiving route decides what it accepts. A reference names the providing Satellite, so
    a route can refuse one from elsewhere, and only a provider can say what an id means.
  - Cancelling runs nothing. `confirm` and `then` work as for any route action.
  - A document that uses it declares
    `"requires": {"client": ["media.picker"], "capabilities": ["media.gallery"]}` if the whole
    interface depends on it. Otherwise a client without a picker, or a server without a
    provider, says so when the action runs.
  - The picker is the shared `media-grid` (thumbnails, groups, paging) with a confirm and a
    cancel: a dialog on the web, a full-screen sheet on Android.

- **`own`** (1.2), on its own: `{"own": "settings"}` opens the Satellite's **own interface** -
  its `page.js` on the web, its native screens in the app - at a section that interface names.
  It is the bridge to what stays native while a Satellite migrates (Photo's settings, phone
  sync, the Locked Folder):
  - The section is a name (lowercase letters, digits and `-`, up to 32) that only the
    Satellite's own interface interprets; shared code passes it through and never names a
    Satellite. An own interface opens its default view for a section it doesn't know.
  - It reaches no route and grants nothing: the own interface keeps every rule it has, such as
    a PIN, a permission or locking again on leaving.
  - A client without an own interface for the Satellite hides a button that opens one, and
    says so as a notice if the action runs from elsewhere (a list row).
  - Back returns to the shared interface: on the web the visit is a browser-history entry of its
    own, and a reload stays on it; in the app the native screen is pushed over the shared one.
  - On the web, a section that is another Satellite hosted by this one (`section_of`, such as
    `#/satellite/Photo/LockedFolder`) opens the host's own page, which hosts it, whichever
    interface the host shows - unless the hosted Satellite opens in its own shared interface
    (or Developer Mode switched it there): then that one, beneath its host.
- **`section`** (1.2), on its own: `{"section": "$.section"}` or `{"section": "Albums"}` opens
  another Satellite that this one hosts, and nothing else.
  - The target is a Satellite whose manifest says `section_of` this one, found in the Engine's
    listing of Satellites, never trusted from document data alone.
  - It opens over this interface, so Back returns here. Mission Control opens it beneath its
    host (`#/satellite/<host>/<name>`), in whichever interface draws it. The app pushes its
    shared interface, or else a screen of the app's own for it: a hosted Satellite's own screen
    is its host's, opened at a section named after it.
  - A host lists its sections from the Engine (`starcore.sections.hosted`: name, title, icon),
    so its document names none of them.
  - A literal name the client can't open (not a section of this Satellite, or nothing it can
    draw) hides the control. A binding is checked when pressed, and says so as a notice.
  - Not in a selection or a tile's quick actions.
- **`locate`** (1.2, change 16), on its own: `{"locate": "$.path"}` shows the folder holding a
  path, in whichever Satellite provides `files.browse` with its optional `locate` operation.
  - The client asks that provider `GET locate?path=` with its own session, and opens the page
    it answers, `{page, params}`, in the provider's shared interface: its route
    (`#/satellite/<name>/<page>?<params>`) on the web, a screen pushed over this one on Android,
    so Back returns here. The answer's `page` must be a page id and every param a string, or the
    client refuses it; the client never builds the other Satellite's page by itself.
  - The answer may carry a param the page does not require (File Explorer's `select`, the
    file's name): a route reads it as `{$params.select}`, empty when absent, and the page can
    mark that row with a list item's `selected` (change 17).
  - A provider that refuses the path (a `404`: outside its roots, protected, not this user's)
    is a notice. With no provider offering `locate`, the control is hidden.
  - Not in a protected document, a selection or a tile's quick actions. In the player's menu
    and as a viewer field's `action`, since change 18 (see
    [The player's additions](#the-players-additions) and `viewer` under Media).
- **`sync`** (1.2), on its own: `{"sync": {"capability": "media.sync"}}` opens the **client's own
  screen** for the document's own provider of that capability, and nothing else.
  - The vocabulary's `sync_capabilities` names which screen:
    - `media.sync` opens `device.media-sync`, the client's background backup of the device's
      media;
    - `audio.library` (change 10) opens `media.audio-offline`, the tracks the client keeps on
      the device (jobs, progress, kept songs with their size, removal, the download settings);
    - `media.cleanup` (change 22) opens `device.media-cleanup`, the client's clean-up screen:
      the device's backed-up media that the provider's rules list, largest first, which the
      person ticks and the client deletes from the device. The list, the file names and the
      deletion never leave the client; see `media.cleanup` under
      [Shared blocks and Satellite capabilities](#shared-blocks-and-satellite-capabilities).
  - The document's own Satellite must provide the capability (checked at load, from its
    manifest); the client takes its enabled provider from the catalog, never another
    Satellite's.
  - The document supplies no text, route, file or setting: the screen is the client's, and
    reaches the provider through the capability's operations alone.
  - A client without that client capability hides the control, and says so as a notice if the
    action runs from elsewhere (a list row). Mission Control has none (a browser can't back up
    in the background, nor delete a device's media); the app's come with its sync screen (S3 of
    [the parity audit](../archive/photos-parity-audit.md)) and its clean-up screen
    ([Freeing space on the phone](../project/phone-cleanup-design.md)).
  - Not in a selection or a tile's quick actions.
- **`download`** and **`share`** (1.2): `{"download": "originals/{$.id}", "name": "$.title"}`
  fetches one of the Satellite's own routes with the client's own session, then saves the file
  (download) or hands it to the system share sheet (share), named `name` (else the route's last
  segment), with no path separator, reserved character or leading dot. Mission Control saves
  through the browser's own download, and shares through the Web Share API where the browser
  can share files; the app fetches the file in its own module, then saves it to Downloads
  (Android 10 and later) or opens the share sheet with the file itself. A client that can't do
  one hides its control. Nothing reaches the Satellite but that GET. One file at a time: not in
  a selection or a tile's `quick` actions.

  A `download` with **`open: true`** opens the file with the platform instead of saving it:
  `{"download": "content?path={$.path}", "name": "$.name", "open": true}`. Mission Control
  opens the route in a new tab with no handle on its page, where the browser shows what it can
  and saves the rest; the Engine sandboxes a file that could run script there (HTML, SVG, XML,
  see [the API](api.md)). The app fetches the file into its private cache and hands it,
  read-only through its `FileProvider`, to whichever app on the phone views that kind of file
  (`ACTION_VIEW`), saying so when none does; opening needs no storage permission, so it works
  where saving doesn't. The route should answer inline, without `Content-Disposition`.
- **`upload`** (1.2), with a `route`: the person picks one or more files on the device, and each
  is sent in turn as the **raw body** of a POST to the route.

  ```json
  {"upload": {"multiple": true}, "route": "upload?path={$params.path}&name={$value.name}",
   "conflict": {"confirm": "A file with this name is already here. Replace it?",
                "route": "upload?path={$params.path}&name={$value.name}&overwrite=1"},
   "then": "refresh"}
  ```

  - `multiple` (default `false`) allows more than one file. While a file is sent, `$value` is
    `{name, size}`: its name made safe by the same rule as a download's, and its size in bytes.
  - The body is the file itself, as `application/octet-stream` whatever its kind, so a route
    tells an upload from a JSON request by its type alone. It is streamed, never held whole in
    memory, and its length is always declared.
  - A **`409`** answer means the file is already there. With `conflict`, the client asks its
    `confirm` (text or a binding), naming the file, then sends it again to `conflict.route`;
    declining skips that file. Without `conflict`, a `409` is that file's failure.
  - Each file is reported: what arrived, what was skipped and what failed, with the route's
    error. Part of a selection is never shown as all of it. `then` (`refresh`, the default, or
    `back`) runs once at least one file arrived.
  - There is no `body`, `method` or `confirm`: nothing reaches the Satellite but those POSTs.
    Mission Control picks with the browser's own file dialog; the app with the system document
    picker, and sends from its own module with the session. A client that can't pick files
    hides the control. One action for the page: not in a selection or a tile's `quick` actions.
- **`choose`** (1.2, change 8), with a `route`: the person picks one row of a list the
  Satellite's own `source` route answers, or names a new one, in the client's own dialog (a
  bottom sheet on Android); the route then gets the chosen row as `$value`. "Add to playlist".

  ```json
  {"choose": {"source": "playlists?editable=1", "items": "$.playlists",
              "item": {"title": "$.name", "subtitle": "$.line", "image": "playlists/{$.id}/picture?size=120"},
              "title": "Add to playlist", "empty": "You have no playlists yet.",
              "create": {"label": "New playlist", "field": "Playlist name", "route": "playlists",
                         "body": {"name": "$value", "tracks": ["$.id"]}}},
   "route": "playlists/{$value.id}/add", "body": {"tracks": ["$.id"], "ask": true},
   "conflict": {"confirm": "This song is already in this playlist. Add it again?",
                "body": {"tracks": ["$.id"], "allow_duplicates": true}}}
  ```

  - `source` is a route of the Satellite's own, read with a GET; `items` binds the list in its
    answer. Inside `item` (`title`, and `subtitle` and `image` if given), `$.` is that list's
    row; everywhere else in the action `$.` stays the row or page the action is on. An `image`
    is a route of the Satellite's own, as a media frame's.
  - `title` heads the dialog, `empty` is shown when there are no rows.
  - `create` (optional) adds a first line, `label`, that asks for a name (`field` is its
    placeholder) and POSTs `create.body` to `create.route` with the typed text as `$value`
    (`{"value": ...}` without a `body`). The new one is not chosen again: the create route does
    the whole thing (make the playlist with this song).
  - A **`409`** from the route means it is already there. With `conflict`, the client asks its
    `confirm`, then sends `conflict.body` (or `body`) to `conflict.route` (or `route`); declining
    sends nothing. Without `conflict`, a `409` is the route's error, shown as such.
  - `then` (`refresh`, `back` or `navigate`) runs after a request succeeded, and the answer's
    `message` is shown. Cancelling the dialog runs nothing. Not in a selection (`in_bulk`).
- **`secure`** (1.2), in a media viewer's or selection's `actions` only: runs one protected
  operation on the items shown or selected, behind the **client's own** unlock prompt.

  ```json
  {"secure": {"capability": "media.vault", "operation": "move_in"}, "item": "$.id",
   "confirm": "Move to the Locked Folder? It disappears from Photos.", "then": "refresh"}
  ```

  - **What it may run:** only what the vocabulary's `secure_operations` lists. So far that is
    `media.vault` / `move_in`: never an operation that lists, reads or takes anything out.
  - **Whose items:** `item` binds each item's id. The client sends references to the
    document Satellite's **own** `media.gallery` items, built from the catalog, never from
    document data. The Engine refuses the action in a document whose Satellite doesn't provide
    `media.gallery`, and the receiving Satellite resolves every reference itself (see
    "References are claims" below).
  - **One request for a selection:** the action runs once for all selected items, with one
    prompt, not once per item.
  - **The unlock is the client's:**
    1. The client asks the provider's `status` whether the session is unlocked.
    2. If it isn't, the client shows its own PIN prompt (and biometrics where it has them),
       asking `unlock` for a single-use grant for exactly these items.
    3. It runs the operation with that grant.

    A grant isn't an unlock, so there is nothing to lock again afterwards; the Locked Folder
    explains it under "Moves from a shared interface". The document supplies no prompt, no
    PIN field and no route, and a form can never be where the PIN is typed.
  - **`confirm` and `then`** (`refresh` or `back`) work as for any action. The answer's
    `failed` items are reported, and partial success is never shown as complete.
  - **A client** without a provider for the capability, or without a prompt for it, hides the
    control. Mission Control's runner and prompt are `mission_control/ui/secure.js`. The
    app's runner is `mobile/src/satellites/ui/secure.ts`; its prompt for `media.vault` is
    `mobile/src/vault/VaultGrantPrompt.tsx`, a native screen for whichever provider the catalog
    names. The shared screen never sees the PIN, only the grant it hands back.

A response may carry `{"message": "..."}`, shown as a short notice; an error response's
`error` is shown the same way. Either way, the page then shows what is actually true again.

### The player's additions

`audio` (1.2, change 9), in a document whose Satellite provides `audio.library`, says what
the client's audio host adds to its player while it plays that Satellite's tracks. Every
action runs with the **playing track** (as the provider's `track` operation answers it) as
`$.`, and with no page around it: no `$page`, `$params`, `$state` or `$sources`, and no
`then`.

```json
"audio": {
  "menu": [
    {"label": "Start radio", "icon": "activity", "action": {"play": {"route": "radio/track/{$.id}"}}},
    {"label": "Go to album", "visible": "$.album_id", "action": {"navigate": "album", "params": {"id": "$.album_id"}}}
  ],
  "album": {"navigate": "album", "params": {"id": "$.album_id"}},
  "artist": {"navigate": "artist", "params": {"id": "$.artist_id"}},
  "library": {"label": "Open Music", "action": {"navigate": "home"}}
}
```

- `menu`: up to 10 entries (`label`, `icon`, `visible`, `action`) shown after the host's own
  (Play next) in the player's More menu. An entry runs `navigate`, `play`, `choose`, `locate`
  (change 18) or a route action.
- A `locate` there shows the folder of the playing track's file. The track the player keeps
  carries no path, so the entry may name `route`, the Satellite's own GET route, resolved with
  the track: the client reads it and resolves `locate` in its answer, as `$.`
  (`{"locate": "$.location", "route": "tracks/{$.id}?page=1"}`). An answer without a path (a
  file the session may not browse) is a notice. The full player closes, and the folder's page
  opens as a navigate's does. `route` is refused on a `locate` anywhere else.
- `album`, `artist`: navigate actions behind the player's title and artist. The id the player
  shows (one of several artists, say) stands in for the track's own `album_id` or `artist_id`.
- `library`: `{label, action}`, a navigate action, the host's way to the Satellite's pages
  (More on the web bar, the end of the menu on Android).
- A navigate opens that page of the Satellite's shared interface wherever the player is, on top
  of what is shown (pushed on Android).
- Without `audio`, the host offers only its own entries. While the Satellite's own interface is
  shown (its `page.js` or its native screens), what that interface registers wins.
- A protected document has no `audio`.

## Formats

| Format | Input | Example |
|---|---|---|
| `text` (default) | anything | `true` → "Yes"; `3.14159` → "3.14"; `null` → "—" |
| `number` | number | `1234.5678` → "1234.57" (no thousands separator) |
| `integer` | number | `7.6` → "8" |
| `percent` | 0 to 100 | `7.34` → "7.3%" |
| `bytes` | bytes, powers of 1024 | `1536` → "1.5 KB" |
| `duration` | seconds | `303` → "5m 3s"; `90000` → "1d 1h" |
| `bitrate` (1.1) | bytes per second, shown in bits | `1880` → "15 kb/s"; `1562500` → "12.5 Mb/s" |
| `byterate` (1.1) | bytes per second | `1536` → "1.5 KB/s" |
| `time` (1.1) | epoch seconds, in the device's time zone | "17:15" |
| `date` (1.1) | epoch seconds | "4 Nov 2026" |
| `datetime` (1.1) | epoch seconds | "4 Nov 2026, 17:15" |
| `relative` (1.1) | epoch seconds | "just now", "42s ago", "5 min ago", "2 h ago", "2 d ago", "in 2 min" |

`unit` is appended after a space: `21.5` with `"unit": "°C"` → "21.5 °C". A non-numeric value
under a numeric format falls back to `text`. Dates and times are written the same way on every
client, whatever its language settings, so the fixtures can test them.

The Engine formats exactly like the clients (`format_value` in `engine/starcore/ui_contract.py`,
checked against the same fixtures), so a Satellite can build a line out of several values -
"8 GB of 16 GB" - that reads like the values the clients format themselves.

## Dashboards, headers and widgets

These are the 1.1 additions that let a Satellite like Status describe a whole monitoring
interface without client code of its own.

**`template: "dashboard"`** lays a page out for reading at a glance. On Mission Control, a run
of `metric` blocks becomes a grid of tiles, a run of charts sits two to a row and so do plain
cards (one holding a table takes the full width); runs of `field` blocks inside a card
become a grid of facts. The page uses the full width. On Android, metrics become two-column
tiles and everything else stacks. It is a layout hint, not a layout language: a document still
cannot place, size or colour anything.

Every page uses the full width on Mission Control too, whatever its template, with no hint
from the document, as Android draws every page at the screen's width.

**`header`** is a band above the navigation on every top-level page: `{source, blocks}`. Its
source is loaded once for all the pages and refreshed on its own. Mission Control puts its
`status` blocks on the right; both clients show a `field` there as one line of context.

**`widgets`** are summaries any client may show outside the Satellite's own pages, such as
Home:

```json
"widgets": [{
  "id": "health", "title": "Status", "icon": "activity",
  "action": {"navigate": "overview"},
  "blocks": [
    {"type": "status", "label": "$.health_label", "tone": "$.health_tone"},
    {"type": "metric", "label": "CPU", "value": "$.cpu_percent", "format": "percent", "max": 100}
  ]
}]
```

A widget without a `source` binds to the state the Satellite already publishes (its `state.py`,
returned with every `GET /api/satellites`), so a client draws it from the listing it already
has, with no request of its own. One with a `source` is loaded by the client that shows it.
A widget's only action is to open one of the Satellite's pages. Widgets suit short summaries
(status, metrics, fields, text, a few list rows). Home shows each enabled Satellite's widgets
in place of the per-Satellite cards it used to hardcode.

## Shared blocks and Satellite capabilities

A Satellite declares the capabilities it provides in its `satellite.toml`:

```toml
[provides."files.browse"]
version = 1
operations = { list = "entries", content = "content", locate = "locate", stat = "stat" }
```

Each operation maps to one of the Satellite's own routes. The Engine checks the declaration
at load time: a capability the vocabulary knows must offer every operation of a protocol
version the Engine knows. A capability with any problem is left out with a warning, so a client
never binds to a half-declared provider. A Satellite may also declare a capability that isn't in
the vocabulary yet. It is registered as declared, ready for a future shared block.

`GET /api/catalog` lists the providers of each capability. Clients use the **first enabled
provider** speaking a version they know. If there is none, a block bound to that capability
says so in place, and a document that `requires` it is not opened.

| Capability | Version | Operations | Shared block |
|---|---|---|---|
| `files.browse` | 1 | `list`: `GET ?path=` → `{path, parent, entries: [{name, type: dir\|file, size, modified}]}`; at the roots (`path` empty) each entry's name is itself an absolute path | `file-browser` |
| `audio.library` | 1 | `search`, `track`, `resolve`, `artwork`; optional `lyrics` - see [Audio playback](media-audio.md) | none yet; the `media.audio` client capability will play it |
| `media.gallery` | 1 | `list`: `GET ?kinds=image,video[&limit=N&cursor=C]` -> `{items: [{id, kind, title, duration, group}], next}` (with `limit`, one page and the next cursor; without it, everything); `thumbnail`: `GET /<id>` -> an image; optional `resolve`: `GET /<id>` -> `{id, kind}` for an item that may be acted on now, `404` otherwise; optional, for the server alone, `original`, `release` and `adopt` (what a `media.vault` provider moves media in and out with) | the client's media picker (the `pick` action), which pages through a provider that pages |
| `audio.session` | 1 | `queue`; optional `history`, `radio`, `preferences`, `favorites`, `stream`, `connect` - see [Audio playback](media-audio.md) | none; the audio host uses it beside the same Satellite's `audio.library` |
| `media.vault` | 1 | `status`, `unlock` (`for` asks for a single-use grant for one move; without it, an unlock of this session that ends after `idle_seconds` without use), `lock`, `move_in` (`{items: [reference], grant?}`); optional `keep` (`POST` -> `{expires_at}`, restarts the idle time), `biometric` (`challenge {key_id, for?}`: the purpose is fixed with the challenge, never beside the signature) and, for the server alone, `sealed` (`GET /<sha256>` -> `{sealed}`, asked of every provider by `starcore.capabilities.sealed`) - see "Moves from a shared interface" in [the Locked Folder](../satellites/locked_folder.md) | none: the `secure` action and protected documents use it, through each client's own unlock prompt. It has no operation that lists or reads what it holds |
| `files.protected` | 1 | `check`: `GET ?path=<absolute path>[&tree=1]` -> `{protected, open, message?}`: whether the path is in a protected area (with `tree=1`, or contains one), and whether this session may reach it now - see "Every Satellite asks the Engine" in [the Locked Folder](../satellites/locked_folder.md) | none: server-side only, and `check` refuses a client's request (`403`). The Engine asks every provider, enabled or not (`starcore.capabilities.protection`), before File Explorer, Photo or Music touch a path; a provider that fails keeps the path closed |
| `media.sync` | 1 | `status` (`GET ?device=` -> `{accepts, max_bytes, chunk_bytes, device}`), `check` (`POST {items: [{sha256, size}]}`, at most 500 -> `{known, wanted}`), `upload` (`GET /<sha256>` -> `{offset}`; `POST /<sha256>?offset=&size=&name=&folder=&taken=` with raw bytes -> `{offset}`, or at the last byte `{status, id, offset}`); optional `devices` (`GET` -> `{devices}`) and `held` (change 22: `POST {items: [sha256]}`, at most 500 -> `{held}`, the digests the provider holds now and can give back: in its library, with the file on its disk; never one in its bin, erased, unknown, or that it only knows was moved somewhere protected, since a record of the move outlives the file). `"device_credentials": true`: the Engine issues a credential that reaches only these routes - see "Phone backup" in [Photo](../satellites/photo.md) | none; the `sync` action opens the client's own sync screen for it (`device.media-sync`, the Android app's, `mobile/src/sync/`). A client asks `held` before it deletes its own copy of a file, and offers no deletion to a provider without it |
| `media.cleanup` | 1 | `rules` (`GET` -> `{kinds, min_bytes, keep_days}`: which of a device's backed-up media its clean-up screen may list; `kinds` is `["video"]` or `["video", "image"]`, and a client keeps `min_bytes` at 1 MiB or more and `keep_days` within 0 to 365 whatever is answered), `report` (`POST` a device's storage summary -> `{}`: `{device, at, partial, storage: {total, free}, media: {video, image: {backed_up, not_backed_up}}, folders: [{name, bytes, backed_up_bytes}], reclaimable: {bytes, count}, freed: {bytes, count}}`, sizes and counts and at most 21 folders, never a file's name; the folders kept out of the backup are one row whose `name` is null); optional `history` (`GET ?device=` -> the provider's own shape, for its own page; refused to a device credential). `"device_credentials": true`, as `media.sync`'s. A provider keys a device by the credential that reports, stamps a report with its own clock, and checks a summary as another party's input - see [Freeing space on the phone](../project/phone-cleanup-design.md) | none; the `sync` action opens the client's own clean-up screen for it (`device.media-cleanup`, the Android app's, `mobile/src/cleanup/`). The provider chooses the rules and keeps the summaries: it never sees the list, a file's name or a digest, and deletes nothing |

| `files.open` | 1 | `open`: `POST {path}` -> `{page, params}`, the provider's page showing that file, `404` when it can't open it or the user may not read it. The provider also declares `types` (required: kinds from the vocabulary's `file_kinds`, `image`, `video`, `audio`), `extensions` (optional, in place of the kinds' lists: a dot and 1 to 10 lower-case letters or digits, at most 64) and `label` (optional, 1 to 40 characters), which the catalog publishes with it | `openers` (change 16). Any number of Satellites may provide it |

`files.browse` also has three optional operations (change 16): `content` (`GET ?path=` -> the
file itself, what a `files.open` provider shows a file from once `stat` has passed), `locate` (`GET ?path=` ->
`{page, params}`, the provider's page for the folder holding it, which the `locate` action
opens) and `stat` (`GET ?path=` -> one entry the session may browse, `404` otherwise), which a
`files.open` provider asks, through the Engine and with the user's own session, before it opens
a path a client sent. The path is never trusted as sent.

A capability's operations are required unless the vocabulary lists them under
`optional_operations`. An operation the version doesn't define is a problem too, so a typo
never registers a provider that only half works.

**Operations for the server alone.** Some operations are asked only by another Satellite or by
the Engine, in-process, through `starcore.capabilities.call` (`sealed` and the moves'
`original`, `release` and `adopt`). Such a request carries a `caller` (the asking Satellite's
name, or the Engine's), which a client's request over HTTP never has; the operation refuses a
request without one (`capabilities.refuse_clients`, `403`). The catalog lists them like any
other operation, but no client calls them.

File Explorer provides `files.browse`; Music provides `audio.library` and `audio.session`; Photo
provides `media.gallery` - its active library only: never the recycle bin, and never anything
in the Locked Folder. The Locked Folder provides `media.vault`, somewhere to move media into
with no way to list or read it, and `files.protected`, which keeps every other Satellite out of
the vault. Mission Control's folder picker for `"path"`-typed
settings also uses it, so no generic code names File Explorer any more.

**References are claims.** A reference a client sends (`{provider, capability, id}`, as a pick
returns) is never trusted as sent. A Satellite about to act on one asks the Engine
(`starcore/capabilities.py`, `resolve_references`), which:
- finds the capability's provider in its own registry, never from the reference;
- refuses a reference naming any other provider or capability;
- asks that provider's `resolve` operation, with the caller's own session, whether the id is an
  item that may be acted on now.

A provider without `resolve` can't have its references acted on.

A capability is a long-term protocol. It is designed from what an existing Satellite already
does, not speculatively, and a new version is added beside the old one.

## Discovery, caching and rediscovery

```
GET  /api/satellites                 each entry: icon_name, icon, icons, provides, ui {contract, revision, error};
                                     plus catalog_revision for the whole set
GET  /api/satellites/<name>/ui       {satellite, revision, document}; ETag = revision; 304 on If-None-Match
GET  /api/catalog                    {contract, revision, capabilities, pending}; ETag; 304
POST /api/catalog/rediscover         re-read metadata from disk (see below)
```

**Revisions** are content hashes:

- `ui.revision` hashes the document;
- `catalog_revision` hashes what every Satellite *is*: names, versions, pages, routes, icons,
  capabilities, UI revisions and whether each is enabled. Live state and status are not
  included.

A client that sees the same revision knows its cached copy is current.

**Caching** is per server and per contract major:

- Android keeps documents in AsyncStorage (`starcore_ui_doc:v1:<server>:<satellite>`). A copy of
  the exact revision `GET /api/satellites` reported opens without a request; anything else is
  revalidated with `If-None-Match`.
- Mission Control relies on the browser's HTTP cache. The Engine sends `Cache-Control:
  no-cache` with an ETag, so the browser always asks, and an unchanged document costs a 304.
  Mission Control's own files and Satellite assets now work the same way instead of
  `no-store`.
- Page data is cached only for a page that asks for it (`offline`, below), and only on Android.
- A cached document stands in for the definition **only while the server is unreachable**,
  marked as such. A 401 or 403 is never answered from the cache: cached definitions are never
  treated as permissions or as a session.

### Offline pages

A page with `"offline": true`, or `"offline": {"omit": ["location", "folder"]}`, is kept by the
Android app, so a person who loses the connection can still browse what they saw. Mission
Control keeps nothing: a browser tab without StarCore has nowhere to load from.

- **What is kept**: only what the page's blocks bind, worked out from the document:
  - every `$.` and `$page.` binding in the page's title and blocks, including inside
    `{placeholders}`;
  - inside a block with `items` (or `rows`), its bindings applied to each item;
  - for each `media-grid`, the same fields of the first 4 pages it loaded after that through
    `more`, with the cursor after the last.

  A page with a `list` that pages (`more`) can't be offline: the Engine refuses it.

  A path keeps only itself (`$.place.city` keeps `place.city`, not the rest of `place`); a
  field bound as a whole keeps its whole value. Everything else the Satellite answered is
  dropped.
- **What is never kept**:
  - a field named in `omit`, wherever it appears (in the page data, in every item, in every
    grid page, at any depth), even where the page binds it. Offline, a viewer field bound to it
    is simply not shown.
  - a token, a resolved URL or an image. Images come from the platform's own cache when it
    still has them, and show the placeholder otherwise.

  The kept copy is unencrypted app storage, and a phone backup may include it, so **a
  Satellite omits what it wouldn't want on the phone that way**: Photo omits each item's GPS
  `location` and its `folder` on the server.
- **`omit`**: 1 to 32 plain field names. A name an item is keyed by (`key`) or reached with (a
  `{$.id}` in an image or a route) can't be omitted: the Engine refuses the document, since the
  kept page would have nothing to show its items by.
- **Scope**: per server, per session (a one-way fingerprint of the session token), per
  Satellite, and per collection (a page, its `params`, and the value of each `choice` its source
  depends on - Photos' Library keeps one copy per grouping). A page whose source depends on any
  other state (a search's text) is never kept, and the Engine refuses to mark it offline.
- **When it is shown**: only when StarCore can't be reached - never in place of an answer that
  refused the request, and never before a live answer has had its chance. The page shows the
  usual "Offline - showing what StarCore said ..." notice with the age of what is shown, tries
  again every 15 seconds and on coming back to the app, and is live again as soon as StarCore
  answers. A grid's next page while offline shows its usual error with "Try again".
- **When it goes**:
  - every live answer replaces what was kept for its collection;
  - any successful action on the Satellite forgets all of that Satellite's collections, so an
    item that was deleted, moved or renamed can't reappear offline (a page that reloads after
    the action keeps itself again);
  - a Satellite's own screens can forget its collections too (Photo's do when they delete a
    photo or move it into the Locked Folder);
  - a 401 or 403 forgets everything kept for the server;
  - signing in, signing out, and removing a server forget everything kept for that server, and
    an earlier session's leftovers are removed when a page opens;
  - after 7 days a collection is no longer shown, and goes.
- **Limits**: 12 collections per server (the least recently used go first) and 512 KB each; a
  collection too large to keep is not kept at all (an older copy is forgotten with it).
- **Storage**: AsyncStorage, one entry per collection
  (`starcore_ui_offline:v2:<server>:<session>:<satellite>:<collection>`) and an index per server.
  The entry is written before the index lists it. An entry is removed when it can't be read
  (and treated as never kept), when the index doesn't list it (an interrupted write), when it
  comes from another session, or when it is past its age.
- **The first store** (`starcore_ui_offline:v1`, which kept whole page data) is removed when the
  app starts, for every server and session, whether an index lists an entry or not, and tried
  again at the next start if storage refused. The current store never reads it.
- **What it can't do**: a change made elsewhere while this phone is offline (a photo deleted
  from the web, moved into the Locked Folder from another device) is only known once StarCore
  answers again. Until then, for at most 7 days and only in a session that was signed in, the
  phone can still list what it kept. A Satellite whose pages must never be seen offline doesn't
  ask for `offline`.

**Rediscovery** is the **Rediscover** button on Mission Control's Satellites page, and
`POST /api/catalog/rediscover`. It refreshes metadata from disk without touching code:

- For each loaded Satellite, it re-reads `ui.json` and the presentational parts of
  `satellite.toml` (`icon_name`, `icon`, `icons`, `provides`) with its icon files. These are
  plain files, read and validated, never imported.
- A new Satellite folder is reported as **pending**: loading it means importing its Python,
  which only happens at the next restart. There is no unsafe hot-loading.
- A loaded Satellite whose name or version changed on disk is reported as **reload
  required**. Its code has changed too, so only the existing per-Satellite **reload** or a
  restart applies it.
- A Satellite whose folder disappeared is reported as **missing** and keeps running until
  StarCore restarts.

A Satellite's reload (an explicit, per-Satellite action that does re-import its code) also
re-reads its `ui.json`. On Android, returning to the Satellites tab picks up new revisions;
there is no Rediscover button there yet.

## Versions and negotiation

The contract is `starcore.ui/<major>.<minor>`:

- **Major** changes break compatibility. A client only renders majors it knows, and shows a
  document for any other major as needing an update. The Engine refuses it at load time.
- **Minor** changes only add: new blocks, keys and formats. A document may declare a newer
  minor than a client knows. That client skips the blocks it doesn't recognise, unless a block
  says `"required": true`, in which case it shows "needs a newer app" in its place.
- The Engine checks strictly for its own minor: an unknown block or key is a typo, refused
  with a reason. A newer minor is checked leniently.
- A document must declare the minor it uses: a `starcore.ui/1.0` document that uses a 1.1 block,
  key, format or binding (or a 1.1 document that uses the 1.2 `play` action) is refused
  ("needs starcore.ui/1.1"), so a client that knows only 1.0
  is never handed one it would draw half of. `vocabulary.json` lists what arrived in each minor
  (`since`).

`GET /api/catalog` reports what the Engine supports (`contract.version`, `majors`, and the
capability protocol versions). Clients check a document's `requires` against their own client
capabilities and the catalog's providers. Both clients claim `media.audio` (the `play` action),
`media.picker` (the `pick` action) and `device.transfers` (a document's `transfers`); the app
also claims `secure.screen`, a window that can't
be captured, which it applies to every protected document, `device.media-sync` (its background
backup) and `device.media-cleanup` (change 22: its clean-up screen, which deletes from the
device the media a `media.sync` provider holds). Both claim `media.audio-gapless`
(the next track starts the moment one ends). Mission Control alone claims the rest of what its
audio host does beyond playing: `media.audio-crossfade`, `media.audio-theme`,
`media.audio-density` and `media.audio-visualizer` (its player's looks); a block names them in
its `requires` (change 14). The other reserved names are
in `vocabulary.json`. The `own` action needs no capability: whether a client has a Satellite's own
interface is its own knowledge, so it hides what it can't open.

A client that meets a block or action it doesn't know skips it (see "Trust and validation").

## Trust and validation

**A document is presentation only and grants nothing.**

- Every route it names is an ordinary Satellite route, behind the same authentication as any
  other. A route enforces its own rules even when the document hides the control; Showcase's
  counter refuses an increment while disabled, whatever the client shows.
- The Engine validates every document at load and rediscovery: structure, vocabulary,
  bindings, route templates, limits (512 KB, 32 pages, 200 blocks per page, nesting depth 4,
  refresh of at least 2 s; from 1.1, 4 sources per page, 4 widgets, 4 series per chart, 10
  columns per table, 8 options per choice). A `$state` or `$sources` binding must name what
  its page declares. A refused document is reported in the Satellite's `ui.error` and never
  served.
- Clients check again, because a client can't assume every server validated what it sends:
  - they render only known blocks;
  - they call only safe, relative routes;
  - they show all text as plain text, never HTML;
  - they draw icons from their own set, or a Satellite's own as checked path data, never an
    SVG;
  - they execute nothing.
- Satellite code is Python with full rights on the server, so the trust decision is
  **installing** a Satellite. A declarative interface keeps a careless one from going further
  in the browser: unlike `page.js`, it can't script Mission Control with the user's session.

## Conformance tests

Both renderers implement the same rules, and these tests keep them in step:

| Implementation | Module | Test |
|---|---|---|
| Engine | `engine/starcore/ui_contract.py` | `engine/tests/test_ui_contract.py` |
| Mission Control | `mission_control/ui/contract.js` | `node --test contracts/ui/tests/web.test.mjs` |
| Android | `mobile/src/satellites/ui/contract.ts` | `mobile/__tests__/uiContract.test.ts` |

All three read `contracts/ui/vocabulary.json` and the fixtures in `contracts/ui/fixtures/`
(bindings, route templates, route safety, formats, valid and invalid documents). A change to
the contract starts there. Formats with times take `options` (`utc`, `now`) in the fixtures,
so every implementation is tested against the same moment in the same time zone.

Status's document is tested on every side too: the Engine checks it validates and that every
route it names exists (`engine/tests/test_status.py`), and the app renders it with its
`view` data (`mobile/__tests__/statusUiDocument.test.tsx`).

`engine/tests/test_client_modularity.py` fails when generic client code names a Satellite.
The couplings that predate 1.0 are listed with their counts, and that list may only shrink.

The example Satellite **Showcase** (`examples/satellites/native/showcase/`) uses every block,
navigation, detail pages, a form, a slider and the shared file browser. It lives outside
`satellites/` so it is never loaded on a real install. To try it, copy the folder into
`satellites/native/` and restart StarCore.

## Current implementation and target

| | Now (contract 1.2) | Target |
|---|---|---|
| Blocks | the 25 above, including `chart`, `table`, `image`, `media-list`, `media-grid`, `search`, `map` and `breadcrumb`; the `dashboard` template | more, minor by minor: `tabs`; templates `list-detail`, `settings`, `media-library` |
| Satellite capabilities | `files.browse` (File Explorer), `files.open` (Photo for images and videos, Music for audio), `audio.library` and `audio.session` (Music), `media.gallery` (Photo), `media.vault` (Locked Folder, `move_in` only through the `secure` action), `files.protected` (Locked Folder, asked by the Engine only), `media.sync` (Photo, a device's backup, and `held` for a device about to delete its copy), `media.cleanup` (no official Satellite: an add-on provides it) | more pickable capabilities (files) |
| Client capabilities | `media.audio` on both clients (the shared audio host, [Audio playback](media-audio.md)), used by the `play` action; `media.picker` (the media picker), used by the `pick` action; each client's own unlock prompt for `media.vault`, used by the `secure` action and protected documents; `secure.screen` on Android; `device.media-sync` on Android (the app's background backup of the phone's media, opened by the `sync` action; [the parity audit](../archive/photos-parity-audit.md), S3); `device.media-cleanup` on Android (the app's clean-up screen, opened by the `sync` action for `media.cleanup`, change 22); `device.transfers` on both clients (the transfers screen, change 19; on Android a notification with its progress); saving, sharing and opening files (`download`, `share`); sending files (`upload`) | |
| Home | `widgets` in each document, drawn by both clients | |
| Sections | `section_of` and the `section` action; a host lists its sections from the Engine's registry | |
| Icons | the shared set; from 1.2 a Satellite's own (`icons/`, validated by the Engine, drawn as paths), with `icon_name` or a neutral circle as fallback | |
| Rediscovery | Mission Control button and API | also on Android; and a CLI command |
| Formats | 12, including rates, dates and relative times | |

## Migration

Every step replaced a hand-written screen only once the shared one reached parity and the
owner had validated it. All of them are retired: Status, File Explorer, Photos, the Locked
Folder and Music each open their shared interface alone
([File Explorer's plan](../archive/file-explorer-migration.md), F1-F7; the rest in
[Remaining work](../project/remaining-work.md)).

1. **Done:** the first document format (a `mobile` route, removed since) and `page.js`; the modularity guard.
2. **Done:** Engine metadata: `icon_name`, `provides`, `ui.json` with revisions and ETags,
   `catalog_revision`, `/api/catalog`, rediscovery, revalidating static files.
3. **Done:** contract 1.0 and both renderers, proven by Showcase.
4. **Done:** remove cheap couplings.
   - Done: icons come from `icon_name`; the folder picker uses `files.browse`; Home draws
     widgets instead of naming Status.
   - Done: a host's sections come from the Engine's registry; Photo's document names no
     Satellite it hosts.
5. Rediscovery and cache controls on Android.
6. **Done (1.1): Status first.** `chart`, `table`, `choice`, `status`, `code`, the
   `dashboard` template, page state and sources, the header and widgets. Status's `ui.json`
   now draws its interface on both clients; its previous web page, Android screen and Home card
   are removed (see "Differences from the interfaces it replaced" in
   [docs/satellites/status.md](../satellites/status.md)).
7. **Capabilities, one at a time, extracted from the existing code:**
   1. `media.gallery` from Photos' grid and viewer. **Done (1.2):** the shared
      `media-grid` block and viewer, and Photo's `ui.json`, now its default interface on both
      clients (see "Shared interface" in [docs/satellites/photo.md](../satellites/photo.md)).
      Photo's own page and screens are removed;
   2. `media.vault` from the Locked Folder. **Done (1.2):** the `secure` action moves
      photos in from Photos' shared viewer and selection, behind each client's own PIN and
      biometric prompt, a document can be protected by the store, and the Locked Folder itself
      has only its shared interface (see [docs/satellites/locked_folder.md](../satellites/locked_folder.md));
   3. `audio.library` and `media.audio` from Music's player, queue and downloads, specified in
      [Audio playback](media-audio.md). **Done (1.2):** the shared audio host on both clients
      and the `play` action, which also plays a Satellite's own tracks (`tracks`, `route`).
      Music's own interface is removed: its shared document is its only one, on both clients
      ([Audio playback](media-audio.md), A1 to A10).

   Each becomes a shared block or module that any Satellite can use, and removes one name check
   from the clients.
8. **Done:** the v0 `mobile` route, its Engine flag (`mobile_ui`) and the app's screens for it
   are removed. `page.js` stays as the web extension mechanism.

Backward compatibility is not required for now: StarCore runs only on the owner's server, on
the latest version, with the latest app ([Remaining work](../project/remaining-work.md)). The app no
longer keeps a fallback for a server without `/api/catalog` or without a Satellite's `ui.json`.
