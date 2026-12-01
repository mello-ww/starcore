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
