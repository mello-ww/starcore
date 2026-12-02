# Android home screen widgets - design

Status: implemented, 2026-12-02 (home screen only). Reference: `docs/reference/android-widgets.md`. Branch `widgets/android-host`, on top of its first slice (the
generic widget host, `docs/reference/android-widgets.md`).

## Why

The first slice put a StarCore widget on the phone's home screen. It shows the UI contract's
`widgets`: the summaries Mission Control's Home and the app's Home draw. The owner wants the
phone's home screen widgets kept apart from those: they are not part of Mission Control's
interface nor of the app's, and they have needs of their own that must not be pushed onto
Mission Control.

What the owner wants first are the widgets of the layouts drawn for the phone, both mockups
("Glass", D, and "Glass orbits", E), on the home screen: the server's
state with its metrics side by side, usage figures as bars or in a ring, a reading in a round
widget, a contribution grid in dots, one-row pills. Once this lands, a
Satellite or an add-on makes such widgets with its own files only: no Engine change, no app
change. And a widget keeps working without the app being opened (today it borrows the app's
session, which ends after 7 days without the app).

## Goals

1. A Satellite declares its home screen widgets in a file of its own, `android_widgets.json`,
   beside its `ui.json`.
2. The mockups' forms, at the sizes D and E give them: a **card** (rows, metrics side by
   side or one under the other, a list as a line of dots), a **round** widget (one figure,
   in a ring on a dotted track when it has a maximum) and a **pill** (one row).
3. A **dots** block: a grid of round dots whose brightness is a level, as a contribution
   graph.
4. A widget can read a route of its own (`source`), not only the published state.
5. The widget reads with a device credential limited to the home screen widgets.

## Later, designed here but not built now

- **Buttons** calling the Satellite's own routes, and a live **timer** block: see "Later".
  The owner wants the layouts' widgets first.

## Non-goals

- No change to the UI contract, Mission Control, the app's Home or its widgets.
- No per-widget size or refresh rate: there is one generic Android widget, its default size
  is fixed in the APK and the person resizes it; Android refreshes at most every 15 minutes.
- No lock screen widget: a lock screen shows it to anyone holding the phone, and not every
  launcher offers other apps' widgets there; the provider keeps `home_screen` only.
- No clock of our own: a widget can only tick in a system font, never in StarCore's. The
  mockups' clock is the phone's.
- No instant updates from the server (push): an open question of the widgets note.
- The data behind the layouts' widgets (contributions, AI usage, weather) comes from add-ons
  built after this, each in its own repository. Screen time and search stay the phone's own
  widgets.

## Anti-goals

- A widget credential that reads more than the home screen widgets need, or reaches a route
  no widget declares.
- A Satellite's name anywhere in the Engine or the app (`test_client_modularity.py`).
- A widget that keeps working after the person signed out of the app.
- A Satellite choosing colours: the widget draws tones and the accent, as the contract's
  clients do.

## Approaches considered

- **A section in `ui.json`.** One document, but `ui.json` is the UI contract: a change there
  updates both clients and the shared fixtures (rule 3), and home screen widgets are not part
  of Mission Control's interface. Set aside by the owner.
- **New forms added to the contract's `widgets`.** Every client would have to draw them
  (rule 4), Mission Control included. Set aside by the owner.
- **Chosen: a separate asset file**, `android_widgets.json`, read only by the Android widget.
  The Engine validates it with the UI contract's own checks for blocks, bindings, routes,
  sources and icons, so a Satellite author writes the grammar they know, and serves it on an
  endpoint of its own.

## The file

```json
{
  "contract": "starcore.android-widgets/1",
  "widgets": [
    {"id": "health", "from": "health"},
    {
      "id": "usage", "title": "Claude", "layout": "round",
      "source": {"route": "usage"},
      "blocks": [
        {"type": "metric", "label": "Claude", "value": "$.session", "format": "percent", "max": 100},
        {"type": "field", "label": "Week", "value": "$.week", "format": "percent"}
      ]
    },
    {
      "id": "contributions", "title": "GitHub",
      "source": {"route": "contributions"},
      "blocks": [
        {"type": "field", "label": "Streak", "value": "$.streak", "unit": "d"},
        {"type": "dots", "values": "$.days", "max": 4}
      ]
    }
  ]
}
```

- **`contract`**: `starcore.android-widgets/1`. A file with another major is refused.
- **`widgets`**: at most 8, each with an `id` (as a page id), unique in the file.
- **`from`**: the id of one of the Satellite's `ui.json` widgets. The widget takes its title,
  icon, source and blocks, so a summary Mission Control shows can also sit on the phone
  without being written twice. A widget with `from` may add `title` and `layout`, never
  `blocks` or `source`. `from` naming no widget of a valid `ui.json` refuses the file.
- **`title`**, **`icon`** (the shared set or the Satellite's own `[icons]`), **`source`** (a
  route of the Satellite, as a contract widget's: `{route, refresh?}`, GET), **`blocks`**: as a
  contract widget's, limited to `status`, `metric`, `field`, `text` and `list`, plus `dots`.
  Without `source`, bindings read the Satellite's published state, as a contract widget's do.
- **`layout`**: `card` (the default), `round` or `pill`; see "Drawing".
- **`dots`** (this file only): `values`, a binding to a list of numbers, oldest first, at most
  371 (53 weeks); `max`, the level drawn at full brightness (default the list's highest);
  `rows`, 1 to 7 (default 7). A value below zero, or not a number, is an unlit dot.
- Limits: a file of at most 64 KB; blocks per widget as a contract widget's.

## Engine

- **Loading.** `android_widgets.json` is read and validated when the Satellite is loaded or
  rediscovered, wherever the Engine reads a Satellite's `ui.json` (native, link and add-on
  Satellites alike): JSON only, never code. A refused file leaves the Satellite working,
  without home screen widgets; the Engine logs its reason and the endpoint below lists it, for
  the Satellite's author. Mission Control shows nothing of it. A new module
  (`engine/starcore/android_widgets.py`) holds the format's own rules and calls the UI
  contract's checks for the rest.
- **`GET /api/android-widgets`** answers, for every enabled Satellite with a valid file, its
  name, title, icon, the widgets with `from` resolved, and its published state:
  `{satellites: [{name, title, icon, widgets, state}], refused: [{name, error}]}`. Nothing
  else: no page, no other Satellite.
- **A device credential for widgets.** `POST /api/auth/devices` takes a new kind beside the
  capabilities, `android-widgets`, from a full session only. Such a credential reaches only:
  - `GET /api/android-widgets`;
  - `GET` of a declared widget's `source` route (its template: a `{binding}` segment matches
    exactly one path segment, the others match as written; the query must be exactly the
    template's, none when it has none, so a source can't be turned into another listing).

  Each request is checked against the declarations of that moment and the Satellite being
  enabled. Like the backup's, it never expires, is listed with the sessions and revoked there,
  and counts toward the server's devices.
- **Security review** of the credential and the matching: done, see "Security review" below.

## Android app

- **The credential.** Signed in, the app asks for a widget credential once (none held, or the
  one held was refused) and hands it, with the server's origin and the accent, to the widget
  package, which keeps it sealed with the Keystore as it does the session today. The widget
  no longer holds the app's session. Signing out revokes it (as the backup's) and the widget
  forgets everything. A server that already has as many devices as it allows answers 409: the
  widget then says so instead of its content. When the widget's reads are refused (the
  credential was revoked elsewhere), the widget package tells the app, which asks for a new
  one the next time it is open. The phone that holds the app's session holds this one too, so
  asking for it at sign-in, rather than when a widget is placed, gives away nothing more.
- **Reading.** One `GET /api/android-widgets`, then each placed widget's `source`, if any. The
  last answer is kept for when the server can't be reached, as today.
- **Choosing.** The configuration screen lists the home screen widgets only. The contract's
  `widgets` are no longer offered on the phone.
- **The Status Satellite** gets an `android_widgets.json` with its `health` widget under the
  same id, so the widget placed on the phone today keeps its content without being chosen
  again, drawn as the mockups' server card.

## Drawing

Everything is drawn as today: text as images in StarCore's fonts (`TextPainter`), shapes as
images, on the glass. The accent marks what the widget is about (a ring's arc, dots, a pill's
dot); a tone keeps its colour (`warn`, `danger`) and wins over the accent; black and white
draws the accent white. The form follows the declaration and adapts to the size the widget is
given; the sizes below are the mockups' (cells of the 5 x 9 grid).

- **card**, 2 x 2 to 5 x 3 (E's server 5 x 2, D's usage 3 x 2, D's and E's contributions 5 x 2
  and 3 x 2):
  - a header: the first `status` block, its dot and label large ("Server healthy"); else the
    title, with the first `metric`'s value in Doto at its right when the widget is narrow;
  - consecutive `metric` blocks: side by side in columns when the card is 4 cells wide or
    more (E: label, value in Doto, a thin segmented bar), one under the other otherwise (D: a
    thicker segmented bar, its label and value under it);
  - a `field` beside a metric's line ("reset 02:14") when it follows that metric;
  - a `list` block is one line of dot chips (each item's tone and title), as many as fit;
  - a `dots` block fills the card's width, as many weeks as fit, the newest at the right.
- **round**, 2 x 2 (E's usage, D's weather): a round glass. With a `metric` that has a `max`,
  an arc in the accent on a dotted circular track, its label above its value in Doto in the
  middle and the next `field` or `text` under it (E). Without one, the icon above the first
  block's value in Doto, large, and its label under it (D). Placed wider, it stays round,
  centred.
- **pill**, 2 x 1 to 5 x 1 (D's screen time, the lock screen mockups' row): one row on a fully rounded glass: the first block's dot or icon, its value in Doto
  and the next `field`'s value as a small label at the end; a `metric` with a `max` puts a
  thin segmented bar under its line, as the lock screen mockups' usage pill.

## Later: buttons and a timer

Not built in this round; recorded so the file's format leaves room for them.

- **Buttons**: at most 3 per widget, `{label, icon?, visible?, route, body?}`, a `POST` to the
  Satellite's own route (a route action's template and safety rules), no `confirm`. The widget
  credential would then also reach a declared button's route, with `POST`, and nothing more.
- **Timer** block: `until` (counts down to it), `since` (counts up from it), `value` (shown
  still). A live count must be a RemoteViews `Chronometer`, which a launcher draws in a system
  font, never Doto (a dot font of the phone's own, if it exposes one by name, is the closest);
  decided when it is built.

## Documentation and checks

- `docs/reference/android-widgets.md`: the file format for Satellite authors (this design's
  "The file" and "Drawing"), the endpoint, the credential; `docs/satellites/README.md` links to
  it; `CHANGELOG.md`; the roadmap's line.
- Engine tests: each rule of the file, the endpoint, the credential (what it reaches, template
  matching, a disabled Satellite, a revoked credential, a session-only endpoint).
- Kotlin JVM tests: reading the endpoint, the layout decisions (which blocks make the header,
  columns or rows of metrics by width, the round form with and without a ring, the pill), the
  dots' levels and columns.
  Jest: asking for, handing over and revoking the credential.
- `test_client_modularity.py`, `npm test`, typecheck, lint, the release build, and the phone.
- A builder check of this design was done by its author (no reviewer agent was asked for).

## Security review (2026-12-02)

Read: `engine/starcore/android_widgets.py`, the credential's checks in `api/server.py`
(`_authorized`, `_device_may_reach`, `_widget_device_may_reach`, `POST /api/auth/devices`),
`describe_android_widgets`, the device credentials in `auth.py`, the Kotlin widgets package
(the store and its sealed credential, the client, the refresh job, the choice screen, the
manifest), the app's hand-over (`mobile/src/widgets/`, `AuthContext`, `ServersContext`) and the
four shipped `android_widgets.json`. Nothing let a widget credential read another Satellite's
routes, the Core's API or a file; four defects were fixed, each with a test that failed first,
and three limits are noted.

**Found and fixed:**

- **A file with a value of the wrong kind stopped the Engine from starting.** A list or an
  object where a name is expected (`"id": []`, an `icon`, a block's `type`) made the check
  itself fail, the error left the loader, and StarCore did not start; a rediscovery answered
  `500`. The same held for a `ui.json`, since before this work. Both loaders now refuse such a
  file like any other, and the Satellite loads without it. It matters more now that an add-on
  brings both files from elsewhere.
- **Comparing a request with a declared source could take hours.** The comparison was a
  regular expression built from the route; with several bindings in one segment or one
  parameter its time grew with a power of the request's length, so one request line of 64 KB
  from a widget credential kept the Engine busy (no shipped widget declares such a route; an
  add-on could). It is now done without one, each literal looked for once: the same answers,
  in a time that grows with the length.
- **A binding could stand for one of the Core's own segments.** A route that is all binding
  (`{$.name}`) matched `ui` and `assets/<file>` below its Satellite, which the Core answers,
  not the Satellite. Only that Satellite's own interface document and assets, which any
  session reads; refused now, so the credential reaches the declared routes and nothing else.
- **A server removed from the app stayed on the home screen.** Removing a server (rather than
  signing out of it) left the widget with its credential, reading and showing it. The widget
  now forgets a server removed from the app, and signing out of one server never empties a
  widget that reads another. With no session left to revoke with, the credential stays in the
  server's device list, as the backup's does.

**What holds:**

- **Asking for the credential.** Only a full session gets one; a device credential asking is
  refused before the handler. It is stored as its SHA-256, counts toward the 32 devices, is
  listed with the sessions and revoked there.
- **What it reaches.** `GET` only; the endpoint by its exact path; below a Satellite, only a
  route one of its widgets declares at that moment, with as many segments and exactly the
  declared query, on an enabled Satellite. The request is cut into segments once, the same way
  for the check and for the route, so nothing is read twice differently. A Satellite's
  declarations open its own routes only, never another Satellite's or the Core's.
- **The file.** JSON only, at most 64 KB, never run; a route is relative to the Satellite, as
  the contract's are.
- **On the phone.** The credential is sealed with a key in the Android Keystore; the app
  allows no backup of its data. It goes only to the origin the app handed over (scheme, host,
  port, nothing else), redirects are never followed, and nothing of it is logged. The tap
  intents are immutable and name this app's own activities; the choice screen, exported for
  launchers, configures only this app's own widgets; the widget is offered for the home screen
  only.

**Noted, accepted:**

- **What the credential reads.** The whole published state of each Satellite that declares
  widgets, not only the values its widgets bind, and each declared source's whole answer: for
  File Explorer's storage ring, the top level of the browser, which names the server's drives
  or mount points beside their sizes. The phone keeps the last answer in the app's private
  storage. A route of its own answering only the totals would be tighter.
- **Changing the active server.** The widget follows the server the app has open: going to
  another replaces the credential, and the one left on the first server stays in its device
  list, unused (its token is gone from the phone), until it is revoked there. Many changes can
  reach the 32 devices; the widget then says so.
- **Revoking the phone's session does not revoke its widget credential** (nor its backup's):
  each is its own line in the list, by design. For a lost phone, revoke all of that phone's
  lines.

## Left to the builder

Exact limits beyond those above, sizes and spacing within the mockups' style, the names of
Kotlin classes.
