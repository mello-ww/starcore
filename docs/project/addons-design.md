# Design: add-on Satellites, in a folder of their own

Status: **implemented** (2026-12-01), after the owner's approval the same day; the plan was
`docs/project/addons-plan.md`. A small change: the Engine, both clients and the docs, no UI
contract change.

## Intent

Today a Satellite is a folder in the StarCore checkout, under `satellites/native/` or
`satellites/link/`. A Satellite developed elsewhere, in its own repository, has nowhere to go
but inside that git clone, which StarCore's own updates touch, and nothing tells anyone that
its code was never looked at by StarCore.

The owner wants two kinds of Satellites by **origin**, independent of their nature (native or
link):

- **Official**: shipped in the StarCore repository, reviewed with it. Nothing changes for them.
- **Add-on**: installed by the owner from somewhere else, official or not. It lives in a folder
  outside the checkout, and wherever it is shown, StarCore says plainly that its code is not
  verified.

## Goals

- Add-ons are discovered from `<data dir>/addons/native/` and `<data dir>/addons/link/`. The
  data dir is `runtime_paths.data_dir()`: `STARCORE_DATA_DIR` if set, else `%APPDATA%\StarCore`
  on Windows and `$XDG_DATA_HOME/starcore` (`~/.local/share/starcore`) on Linux. It is writable
  by the service and survives StarCore updates.
- An add-on loads, reloads, starts and stops exactly as an official Satellite does: discovery
  at start, "pending" on rediscovery until a restart, the per-Satellite reload.
- Every Satellite carries an **origin**, `"official"` or `"addon"`, sent to both clients with
  the rest of its entry and with a pending one.
- Mission Control and the Android app (parity) mark an add-on with an **Add-on** pill on the
  Satellites list and on its details, and show a warning on its details, in substance: *"Add-on:
  its code is not verified by StarCore and runs with the same rights as the server. Only install
  what you have read or whose author you trust."* Rediscovery's "found, restart to load" message
  says when what it found is an add-on.
- An add-on whose manifest name is the name of an official Satellite (case-insensitive, as the
  registry compares names) is not loaded, with a warning: the official one always wins. Two
  add-ons with the same name: the first in discovery order wins, the same warning for the other.

## Non-goals (later, each its own piece)

- Installing from a .zip, by dropping it in a folder or sending it from the Satellites page.
- Permissions declared in the manifest and granted by the owner, and their enforcement (the
  Engine's own doors, then a Python audit hook; a separate process is further still).
- Separating a Satellite's settings and data from its code: `config.toml` and whatever it
  stores stay in its own folder, which at least is no longer inside the git clone.

## Anti-goals

- No change to the official Satellites, their folders or their packages.
- No Satellite named in shared code (the modularity guard,
  `engine/tests/test_client_modularity.py`).
- No hot-loading of code: a new add-on still waits for a restart, as any new folder does.
- No path from the owner's machines in code or docs: only the generic defaults above.

## Approaches considered

1. **A separate folder, origin from where it lives, a warning** (chosen). The least change:
   the loader learns two more folders, the entry one more field, the clients one pill and
   one warning.
2. **A permission model in process**: the manifest declares folders, hosts, programs and
   capabilities, the owner grants them, the Engine checks its own doors and a Python audit hook
   stops undeclared file, network and process access from add-on code. Real for an add-on in
   good faith, not a sandbox against one written to escape it. Deferred by the owner.
3. **Each add-on in its own process**, under a restricted system account, speaking to the
   Engine over a channel. True isolation, weeks of work (routes, capabilities, signals and
   streams over the channel, a restriction per system). Set aside.

Approach 1 keeps the door open to 2 and 3: they change how an add-on is held, not where it
lives or how it is shown.

## Decided

- The folder is `addons/` in the data dir, with `native/` and `link/` inside, mirroring the
  repository; the nature still comes from the folder, so the manifest does not change.
- The Engine creates `addons/native/` and `addons/link/` at start when they are missing, so the
  owner sees where to put an add-on.
- An add-on's Python package is `addons.<type>.<folder>`, not `satellites.<type>.<folder>`, so
  an add-on folder named like an official one can never shadow or be shadowed by its modules.
- `origin` is part of the catalog revision (it is part of what a Satellite *is*).
- The Engine's status counts add-ons too (`satellites.addons`), next to `native` and `link`.

## Left to the builder

- The exact wording of the pill and the warning, within the substance above, in the clients'
  existing styles (a neutral pill, the warning in the danger or warn tone the clients already
  use for such notices).
- Where the warning sits on Mission Control's details and on Android's Satellite screen.
- How the Engine's own tests point the add-ons folder at a temporary directory
  (`STARCORE_DATA_DIR` already serves that purpose).

## Docs

- `docs/satellites/README.md`: where an add-on goes, what origin means, the warning.
- `docs/guide/deployment.md`: the add-ons folder on Linux, under the service's data dir.
- `docs/concepts/terminology.md`: "add-on" and "official".
- `CHANGELOG.md`.

## Second step: installing from a .zip, settings and data apart

Status: **implemented** (2026-12-01), after the owner's approval the same day; the plan is the second part of
`docs/project/addons-plan.md`. The Engine, both clients and the docs, no UI contract change.

### Intent

Installing an add-on today means copying a folder by hand into the data dir. The owner wants
to hand StarCore a `.zip` instead, by dropping it in a folder or sending it from the
Satellites page, and wants StarCore to keep that zip intact and unpack it, with everything in
it, into the right folder, reading the manifest to know whether it is native or link. An
update is a newer zip of the same add-on. For an update to be safe, an add-on's settings and
the data it stores must live outside its code folder, which an update replaces: today a
Satellite keeps both in its own folder (`config.toml`, and relative paths such as
`storage = "data"` resolve inside it).

### Goals

- **Where a zip goes.** The owner drops `<anything>.zip` in `<data dir>/addons/`, or sends it
  from the Satellites page of Mission Control or of the Android app (parity). A sent zip is
  checked at once and saved as `addons/<folder>.zip`, where a dropped one would be: either way
  it then **waits for a restart**, as any new Satellite does. Rediscovery lists a waiting zip
  under `pending`, with `"update": true` when it replaces an add-on already installed.
- **What a zip holds.** Exactly one `satellite.toml`, anywhere in it: its folder is the
  Satellite, unpacked with everything below it; the rest of the zip is ignored. So a zip made
  from a repository whose Satellite sits in a subfolder (`repo-main/satellite/...`, as a
  "Download ZIP" gives) installs as it is. The manifest must say `type = "native"` or
  `type = "link"`; that key is read only for a zip (a folder still takes its nature from where
  it is).
- **Where it is unpacked.** At start, before discovery, every waiting zip is checked again and
  unpacked into `addons/<type>/<folder>/`. The folder's name comes from the manifest's name:
  lower case, anything but letters, digits and underscores turned into `_`
  (`MusicOrganizer` gives `musicorganizer`). The zip itself is then moved, unchanged, to
  `addons/packages/<folder>.zip`: the copy of what is installed. The unpacked folder gets a
  `.starcore-package` file naming that zip and its SHA-256, which marks it as installed from
  a package.
- **Updates.** A waiting zip whose folder holds an add-on installed from a package replaces
  that folder's code entirely at the next start; its settings and data are untouched (below).
- **Refused, with a sentence saying why** (at once when sent, in the log and rediscovery's
  `errors` when dropped; a refused dropped zip stays where it is):
  - not a zip, encrypted, an entry with an absolute path, a drive, a `..` part, or a link;
  - more than 10,000 entries, or more than 500 MB once unpacked (counted while unpacking, not
    trusted from the zip's headers); a sent zip larger than 200 MB;
  - no `satellite.toml`, more than one, or one StarCore cannot read, or without a valid `type`;
  - a name (ignoring case) that is an official Satellite's, or another add-on's;
  - a folder that already exists but was not installed from a package (a hand-installed add-on
    or a development link): the owner removes it first.
- **Settings and data apart.** Every Satellite gets `satellite.data_path`. For an official
  Satellite it is its own folder, as today, so nothing changes for them. For an add-on it is
  `<data dir>/addons/data/<folder>/`, created when it loads: its `config.toml` lives there
  (its `config.default.toml` stays with its code), and an add-on resolves relative paths
  against `data_path`. A `config.toml` found in an add-on's code folder is moved there once.
  A `config.toml` inside a zip is not unpacked.
- **The Satellites page.** Beside Rediscover, an **Install add-on** button: the owner picks a
  `.zip`, reads the add-on warning and confirms, the file is sent, and the answer says what
  will be installed (name, version, native or link, new or an update) and that StarCore must
  restart, or why it was refused.

### Non-goals

- Removing an add-on from the page (the owner deletes its folder, its zip in `packages/` and,
  if wanted, its data folder).
- Applying a zip while StarCore runs: a zip only ever changes files at start, before any
  add-on code is loaded, so no file is replaced under running code.
- Installing from the terminal (dropping the zip in the folder is the terminal's way).
- Permissions, and any isolation of an add-on's code (still the first step's non-goals).

### Anti-goals

- No change for official Satellites: their folders, packages, settings and data stay where they are.
- Nothing from a zip is written outside `addons/<type>/<folder>/`, whatever its entries say.
- No Satellite named in shared code; no path of the owner's machines in code or docs.

### Approaches considered

1. **Zips applied at start only** (chosen). A sent zip is checked at once and waits; at start
   StarCore unpacks it before discovery. Nothing ever replaces files under loaded code.
2. **New add-ons unpacked at once, updates at start.** Saves a step for a first install, but
   two paths to keep right, and a first install still needs a restart to load.
3. **Re-unpack from `packages/` whenever the folder differs from its zip.** Self-healing, but
   deleting an add-on's folder would bring it back at the next start: surprising.

### Decided

- The waiting zip sits in `addons/`, the installed copy in `addons/packages/`, the unpacked
  code in `addons/<type>/<folder>/`, the settings and data in `addons/data/<folder>/`.
- Unpacking goes to a staging folder under `addons/.staging/`, then takes the target's place
  (the old folder removed after), so a failed unpack leaves the installed add-on as it was.
- `POST /api/catalog/addons`, its body the raw zip (as the clients already stream uploads),
  for an administrator's session only: a device credential is refused.
- Since add-ons' data folders are keyed by folder name, an add-on whose folder name is already
  used by a loaded add-on of the other type is skipped with a warning.

### Left to the builder

- The exact wording of the button, the confirmation and the answers.
- Whether the page shows the upload's progress (the sizes are small).

### Docs

- `docs/satellites/README.md` ("Add-ons": the zip, `type`, `data_path`), `docs/reference/api.md`
  (the endpoint, `update` in pending), `docs/guide/deployment.md` (the folders), `CHANGELOG.md`.
