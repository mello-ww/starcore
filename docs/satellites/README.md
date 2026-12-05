# Satellites

Satellites are installable modules that extend StarCore without modifying the Engine.

They are discovered, loaded and managed by the Engine through a common extension system.

A Satellite can:

- expose API endpoints
- emit Signals (planned: the Signal Bus is not built yet, see the [Roadmap](../project/roadmap.md))
- store data
- describe its interface for every client (`ui.json` - see [UI contract](../reference/ui-contract.md))
- provide capabilities other Satellites' interfaces can use (`[provides]`)
- contribute pages to Mission Control
- provide CLI commands (see CLI)
- publish state to Mission Control

Clients know UI contracts and capabilities, not individual Satellites: a new Satellite that
describes its interface with `ui.json` works in Mission Control and the Android app without
any change to either.

## Publishing state

A Satellite can publish state to Mission Control by adding a `state.py` module to its
directory, following the same convention as commands (module name = entry function name):

```
satellites/native/status/state.py
    -> def state(engine, satellite) -> dict
```

The Engine calls it whenever the API is asked for Satellites, and returns the dictionary
as-is. Keys are free: Mission Control renders them generically, so a Satellite decides
what it publishes without any change to the Core or to the web interface. A Satellite
without a `state.py` simply publishes nothing.

The function receives the Engine and its own Satellite, which gives it access to Core
state and to its own manifest and configuration. A provider that fails or returns
something other than a dictionary is reported as a warning and treated as empty state,
so one Satellite cannot break the dashboard.

## Serving data and files

A Satellite can answer requests of its own by adding an `api.py` module that returns a
mapping of route names to handlers:

```
satellites/native/photo/api.py
    -> def routes() -> {"library": handler, ...}
```

Every route is mounted below the Satellite, so `"library"` is served at
`/api/satellites/photo/library`, and anything after the route name reaches the handler as
path segments. A handler receives a `Request` (the Engine, its own Satellite, the method,
the remaining path, the query and a parsed JSON body) and returns a `Response`, both from
`starcore.api.response`:

```python
from starcore.api.response import error_response, file_response, json_response
```

GET and POST reach Satellite routes; other methods are refused by the Core. A handler that
raises is reported as a warning and answered with a generic error, so a Satellite cannot
take Mission Control down or leak a trace to the browser. A Satellite that serves files is
responsible for making sure the paths it returns belong to its own storage - the Core
serves what it is given.

## Running a background service

A Satellite that needs something running for as long as StarCore does declares it in
`satellite.py`:

```
satellites/native/photo/satellite.py
    -> def start(engine, satellite)
    -> def stop(engine, satellite)
```

The Core calls `start` for every enabled Satellite once discovery is finished, and `stop`
when it shuts down. Both are optional, and a hook that raises is reported as a warning and
otherwise ignored, so a Satellite that fails to start cannot stop the Core from running.

Setting `services = false` under `[satellites]` in `engine/config.toml` starts the Core
without any Satellite service, which is what the test suite does so a run never binds a port
or writes into a Satellite's real storage.

## Status and icon

`describe_satellite()` (`starcore/api/payloads.py`) reports a generic `status` for every
Satellite - `"running"`, `"stopped"`, `"disabled"` or `"error"` - computed entirely from
things the Core already knows: whether the Satellite is enabled, whether it declares a
background service at all (`Satellite.has_service`, `True` whenever `satellite.py` defines
`start` or `stop`), whether `[satellites].services` is on, and the outcome of its last
`start`/`stop` hook (`Satellite.running` / `Satellite.last_error`, updated by `_run()` on
every hook call). None of this is per-Satellite branching - a Satellite with no `satellite.py`
at all is simply `"running"` whenever it's enabled, since there's nothing that could be
stopped out from under it.

A Satellite can also declare its icons in its `satellite.toml`:

```toml
icon = "logo"
icon_name = "camera"

[icons]
logo = "camera"
```

`[icons]` lists the Satellite's own icons, each drawn from `icons/<name>.svg` beside its
`satellite.toml` and paired with the shared icon that stands for it when its file is refused.
`icon` names the one that stands for the Satellite itself, in the sidebar, on its card, on Home
and in the app's Satellites list. The Engine validates every file at load time and turns it
into path data both clients draw in their own colour (`engine/starcore/icons.py`; the rules
are in [UI contract](../reference/ui-contract.md), "A Satellite's own icons"). A refused file or a missing
one is reported with a warning and keeps its fallback, rather than failing the whole
Satellite; an `icon` that isn't in `[icons]` is dropped. Its `ui.json` may name its own icons
wherever it names a shared one. The Core holds no name-to-icon mapping of its own.

`icon_name` names an icon from the shared set every client draws natively
(`contracts/ui/vocabulary.json`, Feather glyph names): what stands for the Satellite when it
ships no icon of its own. A name outside the set is dropped with a warning, and clients fall
back to a generic icon.

A Satellite whose interface lives inside another Satellite's page can say so:

```toml
section_of = "Photo"
```

`describe_satellite()` reports it as `section_of` (`null` otherwise). Mission Control then
gives it no sidebar entry or Home card, and opens `#/satellite/<it>` as
`#/satellite/<host>/<it>`, handing the host page that section name in its mount context
(`context.section`) and through `cleanup.showSection(section)` while it's showing. The
Android app leaves it out of the Satellites list. It is presentation only: the Satellite
keeps its own routes, data and configuration, and they are exactly as protected as any
other's. The Locked Folder uses this to appear as a tab of Photos. A host's shared interface
lists the Satellites it hosts with `starcore.sections.hosted(engine, host)` (name, title from
the hosted document, `icon_name`), and opens them with the `section` action, so it names none.

## Enabling, disabling and reloading

Every Satellite - native or link, with or without a background service - can be enabled,
disabled and reloaded from Mission Control's Satellites page, or directly through
`POST /api/satellites/<name>/enable|disable|reload` (see `docs/reference/api.md`). This is generic: it
is implemented once, entirely in the Core (`StarCore.set_satellite_enabled()` and
`.reload_satellite()`), and works the same way for every Satellite without any of them having
to do anything beyond the `start`/`stop` hooks described above.

Disabling calls `stop`, then persists `enabled = false` to the Satellite's `config.toml` -
but only once `stop` actually succeeds, so a Satellite whose service fails to stop is not
falsely reported as disabled. Enabling does the same in reverse with `start`. Reloading calls
`stop` (if the Satellite is currently enabled), rebuilds the Satellite from disk exactly the
way discovery does - a fresh read of its manifest and config, and a fresh import of its
`state.py`, `api.py` and `satellite.py` - and, if it's still enabled, calls `start` again. A
Satellite whose manifest can no longer be read, or that fails to stop before a reload, is
left registered and running exactly as it was rather than replaced or left half-restarted.

None of this reaches into what a Satellite's `start`/`stop` actually do, or restarts the Core
or any other Satellite - reloading Photo does not touch Music, and does not require Mission
Control itself to restart. A Satellite's routes, commands and Mission Control page are all
rebuilt as part of a reload; only its already-imported submodules (anything a `state.py` or
`api.py` reaches with `from .library import ...`) keep the code they had at the last
successful (re)load, the same way any other Python import caching works.

## Describing an interface

A Satellite that ships a `ui.json` beside its `satellite.toml` gets a page in Mission Control
and a screen in the Android app, drawn by each client's shared renderer from the same
description: pages, navigation tabs, and blocks (fields, metrics, lists, buttons, toggles,
sliders, forms, the shared file browser) bound to the JSON its own routes return. It is the
default way to give a new Satellite an interface. The full specification is
[UI contract](../reference/ui-contract.md); the example Satellite `examples/satellites/native/showcase/`
uses every block.

The file is static and read without importing any code, so the Engine validates it at load
time (a refused document is reported, with the reason, in the Satellite's `ui.error`) and
rediscovery can refresh it while StarCore runs. Its actions are ordinary requests to the
Satellite's own routes, relative to `/api/satellites/<name>/`: a document can never reach
another Satellite or a Core endpoint, and a route keeps every check of its own.

### Home screen widgets on Android

A Satellite can also offer widgets for the phone's home screen with an `android_widgets.json`
beside its `ui.json`: the contract's blocks (or one of its `ui.json` widgets, by `from`), a
form (`card`, `round` or `pill`) and a `dots` block of its own, read by the app's "StarCore"
widget with a credential limited to them. They are not part of the UI contract: Mission
Control and the app's pages never read them. See [Home screen widgets](../reference/android-widgets.md).

## Providing a capability

A Satellite can provide a service that other Satellites' interfaces use without knowing it:

```toml
[provides."files.browse"]
version = 1
operations = { list = "entries", content = "content", locate = "locate", stat = "stat" }
```

Each operation maps to one of its own routes. The Engine lists providers in
`GET /api/catalog`, and shared blocks are bound to the capability, never to a Satellite: any
`ui.json` can embed a `file-browser`, and Mission Control's folder picker uses the same
capability. The known capabilities and their protocols are in "Shared blocks and Satellite
capabilities" in [UI contract](../reference/ui-contract.md).

## Contributing a Mission Control page

A Satellite that ships `mission_control/page.js` gets its own page in Mission Control,
listed in the sidebar under SATELLITES. The file is an ES module exporting `mount`:

```javascript
export function mount(context) { ...; return () => cleanup(); }
```

`context` carries the container element to render into, the Satellite's own payload, and an
`api` helper bound to the Satellite's routes (`get`, `post` and `url`). The returned
function, if any, is called when the user navigates away. An optional
`mission_control/page.css` next to it is loaded with the page, and everything under
`mission_control/` is served read-only from `/api/satellites/<name>/assets/`.

A `page.js` is a trusted, first-party extension for the web only: it runs with the full
rights of the signed-in page, and neither the Android app nor the desktop app can use it. No
Satellite shipped with StarCore has one any more: each is drawn from its `ui.json` alone. A
new Satellite should describe its interface with `ui.json` (see "Describing an interface"
above), and use `page.js` only for what the shared blocks can't express yet. If a Satellite
ships both, both clients use `ui.json`; its `page.js` is Mission Control's fallback, and
Developer Mode can switch to it. With its document marked `preview`, it is the other way
round: the `page.js` stays the web's default until the shared interface reaches parity.

A Satellite without a page still gets one: Mission Control renders whatever it publishes
through `state.py` as generic labelled values. A Satellite that provides none of these is
listed on the Satellites page but has no page of its own.

## Exposing configuration

A Satellite that wants its own settings editable from Mission Control simply names one of
its `api.py` routes `"configuration"`:

```
satellites/native/photo/api.py
    -> def routes() -> {..., "configuration": handler, ...}
```

That name is the entire contract with the Core. `describe_satellite()` reports
`"configurable": true` for any Satellite with a `"configuration"` route, Mission Control
shows a gear button on its card (and, on the Satellite's own page, in the topbar) whenever
that flag is set, and the button opens a generic modal that renders whatever fields the
route's GET response describes. The Core never sees a Satellite's setting names or their
meaning - a Satellite that doesn't name a `"configuration"` route simply has no gear button,
the same way a Satellite without `mission_control/page.js` simply has no page.

The Core does not prescribe a request or response shape beyond what a Satellite route
already follows (GET and POST, `Request` in, `Response` out - see "Serving data and
files"), but the convention every native Satellite follows, and that Mission Control's
generic modal is built against, is:

```
GET  /api/satellites/<name>/configuration
    -> {"settings": [{"key", "value", "description", "live_value", "pending_restart"}, ...],
        "restart_required": bool, "note": string|null}

POST /api/satellites/<name>/configuration  {"key": ..., "value": ...}
    -> the same shape, after validating, persisting and applying one setting
```

A setting descriptor may also carry an optional `"type"`. The only value defined so far is
`"path"`, meaning the setting is a filesystem directory (Photo's `photo_directory` and
Music's `library` both use it - see `docs/satellites/photo.md`); Mission Control's generic modal reacts
to it by adding a "Browse…" button next to the field, so a directory can be picked instead
of typed. The picker browses through whichever enabled Satellite provides the `files.browse`
capability (File Explorer does - see "Providing a capability" above); it used to look for a
Satellite named `"FileExplorer"`, and no longer names one. A Satellite with a `"path"`-typed
setting still works with no provider present or enabled - the field simply has no Browse
button, and typing a path directly still works.

A rejected value answers with the Core's usual `error_response` (HTTP 400, `{"error":
"..."}`), which Mission Control's modal renders as a validation error next to the field
instead of closing it - the same pattern `engine_config.py`'s own `Configuration.set()`
uses for the Core's `[server]` settings. `live_value` and `pending_restart` let a Satellite
say a setting was saved but the running service hasn't picked it up yet, for a value that
can't simply be re-read from a live listener; a Satellite whose service can just be
restarted (see "Running a background service") can instead apply the change immediately and
report it through `note` instead.

Everything else - which settings exist, their defaults, validation and where they persist -
belongs entirely to the Satellite. `starcore.satellite_config.SatelliteConfig` (a
Satellite's own `config.toml`, matching the loaded manifest) gained a generic `set(key,
value)` alongside its existing `get()`, so a Satellite can persist a change with a single
call; it writes the one key back to the file with the same comment-preserving, targeted edit
`engine_config.py` uses for `engine/config.toml`, and otherwise does no validation of its
own - that stays the Satellite's job, exactly as `Configuration.set()` leaves validation to
its caller for the Core's own settings.

A Satellite that ships a `config.default.toml` beside its `config.toml` gets its defaults kept
up to date automatically the same way the Core's own `[server]` settings do: discovery fills in
any key an installation's `config.toml` is missing from it, and never touches a key that's
already there - see `docs/guide/deployment.md`, "Keeping configuration up to date".

## Developer Mode

Developer Mode is one switch, the terminal icon at the top right of Mission Control and of the
Android app's tabs (also under Settings on Android). It decides whether advanced settings,
diagnostics and developer tools are **shown**. It is off by default and remembered per account
in each browser, and per server on each phone.

It is a visibility preference, **never a permission**. The server neither knows nor checks it:
every route keeps its own authentication and authorization, a signed-in caller can still read or
change a "developer" setting through the API, and nothing secret (tokens, keys, PINs) is ever
added to a response because it might be shown. Hide only what is advanced; never hide what a
user needs day to day, or security information (Locked Folder's lockout and problems stay visible).

A Satellite opts in without a toggle of its own, in whichever of these it uses:

- **Settings**: add `"developer": True` to a setting your `configuration` route describes. The
  generic configuration dialog, and any page or screen that renders the settings, shows it only
  in Developer Mode, with a line saying how many advanced settings are hidden.
- **Mission Control page**: put a `data-developer` attribute on any element (one rule in
  `mission_control/home.css` hides it), and `data-developer-hint` on a short note that should show
  only outside Developer Mode. For anything that must react in code, `mount()`'s context has
  `developer`: `developer.enabled` and `developer.subscribe(fn)` (returns an unsubscribe function),
  for example to leave a section that just disappeared - Status's Diagnostics tab does this.
- **Shared interface (`ui.json`)**: add `"developer": true` to a block (a key every block has,
  see `docs/reference/ui-contract.md`); both clients leave it out unless Developer Mode is on.

Applied so far:

| Where | Shown only in Developer Mode |
|---|---|
| Mission Control | the Console; Mission Control's address and port (Configuration keeps Active sessions); Satellite reload buttons; each Satellite card's version, author and commands |
| Android | the Console and Config tabs |
| Music | exclude, min_duration, missing_metadata, scan_interval, ffmpeg, transcode_workers, transcode_cache_mb; transcode format; the Missing files and Transcoding tiles |
| Photos | sync_default_path |
| Status | the Diagnostics tab |

File Explorer has nothing advanced on its page, and no setting at all: it browses whatever
this StarCore process can reach (see "Worked examples" below). Docker Links, Wings and AI Satellites use the same three
hooks; nothing in the shell needs to change for them.

## Satellites with several modules

A Satellite directory is importable as a package, so a Satellite that outgrows a single
file can split itself up and use relative imports (`from .library import ...`) from its
`state.py`, `api.py` and its commands.

## Types of Satellites

### Native Satellites

Native Satellites provide functionality directly within StarCore.

Examples include:

- Status
- FileExplorer
- Photos
- Music

### Link Satellites

Link Satellites integrate third-party applications and services.

Examples include:

- Docker
- Jellyfin
- Home Assistant
- MQTT

Both categories share the same lifecycle and extension model. The only difference is their purpose.

## Add-ons

Where a Satellite comes from is a second, separate question from what it does. Every
Satellite has an **origin**:

- **Official**: shipped in the StarCore repository, under `satellites/native/` or
  `satellites/link/`, and reviewed with it.
- **Add-on**: installed by the owner from somewhere else (its own repository, someone else's
  work). It lives outside the Git checkout, in the data dir (`docs/guide/deployment.md`,
  "Runtime data location"):

```
<data dir>/addons/native/<folder>/     an add-on that works within StarCore
<data dir>/addons/link/<folder>/       an add-on that links an outside service
```

The data dir is `%APPDATA%\StarCore` on Windows, `$XDG_DATA_HOME/starcore` (by default
`~/.local/share/starcore`) on Linux and macOS, or `STARCORE_DATA_DIR` when it is set. StarCore
creates `addons/native` and `addons/link` empty when it starts, so it is plain where an add-on
goes. An add-on folder is laid out exactly like an official Satellite's (`satellite.toml`,
`api.py`, `ui.json`...), and nothing in its manifest says it is an add-on: where it lives does.

How an add-on loads:

- Discovery reads the repository's folders first, then the add-ons'. A Satellite whose name
  (ignoring case) is already loaded is skipped with a warning, before any of its code runs:
  an official Satellite always wins over an add-on of the same name. A folder's name becomes
  a Python package, so it holds only letters, digits and underscores (`my_notes`, not
  `my-notes` or `notes.v2`); any other is skipped with a warning.
- Like any new folder, an add-on dropped in while StarCore runs is pending until the next
  restart; rediscovery lists it with `"origin": "addon"`, or under `errors` when its name is
  already taken. Reloading an add-on works as for any Satellite; a reload whose manifest
  was renamed to another Satellite's name is refused, so an update can never make an add-on
  take an official Satellite's place.
- Its modules, its commands' included, are imported as `addons.<type>.<folder>`, never `satellites.<type>.<folder>`, so
  an add-on folder named like an official one stays apart from it. Relative imports
  (`from .library import ...`) work the same.
- Its settings and data live apart from its code, in `<data dir>/addons/data/<folder>/`, so
  replacing its code (an update) never touches them. Its `config.toml` is there (its
  `config.default.toml` stays with its code); one left in its code folder is moved there once.
  Every Satellite has `satellite.data_path`: an official Satellite's own folder, as always, and
  this folder for an add-on. **An add-on resolves relative paths against `data_path`**
  (`storage = "data"` means `data_path / "data"`), never against `satellite.path`. Two add-ons
  can't share a folder name across `native/` and `link/`: the second is skipped with a warning.

### Installing an add-on from a zip

An add-on can come as a `.zip`, sent from the Satellites page (Mission Control's **Install
add-on** beside Rediscover, or the same button on the Android app's Satellites list) or dropped
in `<data dir>/addons/`. Either way it waits there, checked, until StarCore next starts; a sent
one is checked at once, so a refusal says why straight away, and rediscovery lists a waiting
zip as pending (`"update": true` when it replaces an add-on installed from a zip).

- **What the zip holds.** Exactly one `satellite.toml`, anywhere in it: that file's folder is
  the Satellite, unpacked with everything below it, and the rest of the zip is ignored. A zip
  of a whole repository whose Satellite sits in a subfolder (`repo-main/satellite/...`, as a
  "Download ZIP" gives) installs as it is. Its manifest must say what it is:

  ```toml
  type = "link"   # or "native"; read only from a zip
  ```

- **Where it goes.** At start, before discovery, StarCore unpacks it into
  `addons/<type>/<folder>/`, the folder named after the Satellite (lower case, anything but
  letters, digits and underscores made `_`: `MusicOrganizer` gives `musicorganizer`), and
  moves the zip, unchanged, to `addons/packages/<folder>.zip`. The unpacked folder holds a
  `.starcore-package` file naming that zip and its SHA-256. A `config.toml` inside the zip (in
  any case) is not unpacked. If the zip cannot be moved to `packages/`, it stays waiting but is
  not unpacked again: its SHA-256 is the installed one.
- **Updates.** A newer zip of the same add-on replaces its code entirely at the next start;
  its settings and data stay. Of two zips of one add-on waiting together, the newest wins.
  The new code is unpacked beside the old first, in `addons/.staging/` (emptied at every
  start), so a failure leaves the installed add-on as it was.
- **Refused**, with a sentence saying why (the zip stays where it was dropped, and the log and
  rediscovery's `errors` say why): not a zip, encrypted, an entry with an absolute path, a
  drive, a `..` part, or a link; inside the Satellite's folder, a name Windows keeps for a device
  (`CON`, `NUL`, `COM1`, `CONIN$`...) or a `.starcore-package` of its own; more than 10,000
  entries or 500 MB once unpacked; a sent zip over 200 MB; no `satellite.toml`, more than one,
  one over 1 MB, or no valid `type`; a name taken by an official Satellite or another add-on; a folder that
  is already there but was not installed from a zip (copied or linked by hand): remove it first;
  a zip of another add-on whose name gives the same folder (`My-Addon` and `my addon`); two
  entries that differ only by case (one file on Windows).
- **Moving a hand-installed add-on to a zip.** Its settings live in `addons/data/<its folder>/`.
  If the zip's folder (from the Satellite's name) is the same, they stay where they are: remove
  the hand-installed folder, after moving anything it keeps in its own folder into its data
  folder. If it differs (`music_organizer` by hand, `musicorganizer` from the zip), move the
  contents of the old data folder to the new one too, before the restart. The refusal says
  which folders.
- **Removing one** is by hand: delete `addons/<type>/<folder>/`, its zip in `addons/packages/`
  and, if its settings and data should go too, `addons/data/<folder>/`; then restart.

**StarCore does not verify an add-on's code.** A Satellite is Python loaded into the Engine:
an add-on has the same rights as the server, whatever it declares. Mission Control and the
Android app mark every add-on and say so: install only what you have read, or whose author
you trust. Permissions an add-on would declare and the owner would grant are not part of
StarCore yet.

## Worked examples

- **Status** (`satellites/native/status/`, `docs/satellites/status.md`) - a background service
  (its metric sampler) feeding one cached snapshot to its routes, its published state (the Home
  widget's data), its CLI namespace and an interface described in `ui.json` - a dashboard with
  charts, tables, a period choice, a header and a Home widget (UI contract 1.1) - over a `view`
  route that shapes the snapshot for display; a bounded SQLite history in StarCore's data
  directory; platform readings behind one backend interface.
- **Photo** (`satellites/native/photo/`, `docs/satellites/photo.md`) - state, routes, a Mission Control
  page, a shared interface in `ui.json`, providers of `media.gallery` and `media.picker`, and
  Satellite configuration, all together.
- **FileExplorer** (`satellites/native/file_explorer/`) - a Satellite with routes, a
  Mission Control page and a read-only shared interface (`ui.json`, a preview, over display
  routes in `views.py`; see `docs/archive/file-explorer-migration.md`) but no background service (`has_service` is `False`, so its status is
  always `"running"` while enabled), and the first to use `file_response(...,
  download_name=...)` and a raw (non-JSON) request body - see "Satellite endpoints" in
  `docs/reference/api.md`. It has no `"configuration"` route and no configured root: it browses
  anywhere this StarCore process can itself reach - the whole Linux filesystem from `/`, or
  every present drive on Windows (`satellites/native/file_explorer/paths.py`'s
  `list_roots()`) - and lets the operating system's own permissions decide what actually
  succeeds, the same as any other program running as the same user. `paths.resolve_path()`
  still rejects malformed input outright (relative paths, empty paths, embedded null bytes)
  and `api.py`'s `_stat()` turns every `OSError` the OS reports (missing, permission denied,
  not a directory, ...) into a clean, specific response instead of a crash or a bare 500 -
  and a real filesystem root or drive can never be renamed or deleted through it - but there
  is no sandboxed root to stay inside of, by design. It is also what Mission Control's
  generic "path"-typed configuration fields (see "Exposing configuration" above) browse
  through, as the provider of the `files.browse` capability backed by this same `entries` route.
- **Showcase** (`examples/satellites/native/showcase/`) - an interface described entirely in
  `ui.json` (the blocks of UI contract 1.0, navigation, detail pages, a form, sliders and the
  shared file browser) over a few in-memory routes, with no client code of its own. It lives
  outside `satellites/` so it is never loaded on a real install; copy it into
  `satellites/native/` to try it.