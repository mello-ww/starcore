# Add-on Satellites Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Satellites installed from elsewhere (add-ons) load from a folder of their own in the
data dir, carry `origin: "addon"`, and both clients say their code is not verified.

**Architecture:** The Engine gains a third and fourth discovery root,
`<data dir>/addons/native` and `<data dir>/addons/link`, discovered after the repository's own.
Every `Satellite` carries an `origin`; the loader registers an add-on's modules under
`addons.<type>.<folder>`; a name already loaded is never loaded twice. The catalog entry,
rediscovery and status carry the origin; Mission Control and the Android app show an add-on in
a group or with a pill, and a warning.

**Tech Stack:** Python 3 standard library (Engine), plain ES modules (Mission Control), React
Native + TypeScript (Android).

**Spec:** `docs/project/addons-design.md`

## Global Constraints

- Add-ons folder: `runtime_paths.data_dir() / "addons"`, with `native/` and `link/` inside.
- `origin` is exactly `"official"` or `"addon"`. The manifest does not change.
- An add-on's Python package is `addons.<type>.<folder>`; an official one keeps `satellites.<type>.<folder>`.
- Discovery order: official native, official link, add-on native, add-on link. A Satellite whose
  name (case-insensitive) is already registered is skipped with a warning, before any of its code
  is imported.
- Warning copy, in substance: "Add-on: its code is not verified by StarCore and runs with the
  same rights as the server. Only install what you have read or whose author you trust."
- No Satellite named in shared code or comments (`engine/tests/test_client_modularity.py`).
- No path from the owner's machines anywhere; docs give only the generic defaults.
- Files stored with LF: run `sed -i 's/\r$//'` on every file written, check `git diff --stat`.
- Commit only the task's files, no attribution lines, never push.

## Review Focus

1. **The test suite on a machine with real add-ons** must not load them: every test engine
   reads add-ons from a disposable data dir. Pinned in Task 1 (tests set `STARCORE_DATA_DIR`).
2. **The data dir cannot be created** (read-only, permission refused): StarCore still starts,
   with a warning, and simply has no add-ons. Pinned in Task 1.
3. **An add-on with the same folder name as an official Satellite** but a different manifest
   name: both load, their modules never collide. Pinned in Task 1.
4. **An add-on dropped in while StarCore runs, named like a loaded Satellite**: rediscovery
   reports it as an error, not as pending, so nobody restarts expecting it. Pinned in Task 2.
5. **Reloading an add-on** keeps its origin and package. Pinned in Task 1.

---

### Task 1: The Engine discovers and loads add-ons

**Files:**
- Modify: `engine/starcore/satellite.py:7-12` (an `origin` attribute)
- Modify: `engine/starcore/satellite_loader.py:28-55`, `:102-128` (origin, package prefix, duplicate names)
- Modify: `engine/starcore/core.py:62-64`, `:160-170` (the add-ons path, the four roots, folders created)
- Modify: `engine/tests/__init__.py` (a disposable data dir for every test run)
- Create: `engine/tests/test_addons.py`

**Interfaces:**
- Produces:
  - `Satellite(..., ui=None, origin: str = "official")`, attribute `satellite.origin`.
  - `SatelliteLoader._discover_directory(path: Path, satellite_type: str, origin: str = "official")`.
  - `SatelliteLoader._build_satellite(satellite_dir: Path, satellite_type: str, origin: str = "official") -> Satellite`;
    package `f"{'addons' if origin == 'addon' else 'satellites'}.{satellite_type}.{satellite_dir.name}"`.
  - `SatelliteLoader.reload(satellite)` passes `satellite.origin` through.
  - `StarCore.addons_path: Path` = `runtime_paths.data_dir() / "addons"`, set in `__init__`, overridable by tests like `native_path`.
  - `StarCore.satellite_roots() -> list[tuple[Path, str, str]]`: `(path, type, origin)` in the discovery order above.

- [ ] **Step 1: Isolate the test run's data dir.** In `engine/tests/__init__.py`, beside the
  update-check default: if `STARCORE_DATA_DIR` is unset, set it to a fresh `tempfile.mkdtemp(prefix="starcore-tests-data-")`
  and remove that directory at exit (`atexit`, `shutil.rmtree(..., ignore_errors=True)`).
  Tests that patch the variable themselves keep doing so.

- [ ] **Step 2: Write the failing tests** in `engine/tests/test_addons.py`. A helper
  `_engine(official=(), addons=())` makes a temp dir with `native/`, `link/` and `addons/`, writes
  each Satellite as `(root, type, folder, name, files: dict)` with a minimal `satellite.toml`
  (`name`, `version = "1.0.0"`, `author = "test"`, `description = "test"`), builds `StarCore`
  from a config like `test_satellite_management._engine` (services off), sets `native_path`,
  `link_path`, `addons_path`, starts it under `redirect_stdout`, and returns the engine and the
  captured output; `addons_path=` overrides the add-ons folder. A second helper
  `_write(folder: Path, name: str, files: dict)` writes one Satellite folder (Task 2 uses it). Tests:

```python
def test_an_addon_loads_from_the_addons_folder_with_its_origin(self):
    engine, _ = _engine(addons=[("link", "organizer", "Organizer", {})])
    satellite = engine.registry.get("Organizer")
    self.assertEqual((satellite.type, satellite.origin), ("link", "addon"))

def test_a_satellite_of_the_repository_is_official(self):
    engine, _ = _engine(official=[("native", "notes", "Notes", {})])
    self.assertEqual(engine.registry.get("Notes").origin, "official")

def test_an_addon_named_like_an_official_satellite_is_not_loaded(self):
    engine, output = _engine(official=[("native", "notes", "Notes", {})],
                             addons=[("native", "other", "notes", {"api.py": MARKING_API})])
    self.assertEqual([s.origin for s in engine.registry.all()], ["official"])
    self.assertNotIn("addons.native.other.api", sys.modules)   # its code never ran
    self.assertIn("[WARNING]", output)

def test_of_two_addons_with_one_name_the_first_discovered_wins(self):
    engine, _ = _engine(addons=[("native", "a", "Dup", {}), ("link", "b", "Dup", {})])
    self.assertEqual([s.type for s in engine.registry.all()], ["native"])

def test_an_addon_folder_named_like_an_official_one_has_its_own_modules(self):
    engine, _ = _engine(official=[("native", "notes", "Notes", {"api.py": ROUTES_API.format(answer="official")})],
                        addons=[("native", "notes", "MyNotes", {"api.py": ROUTES_API.format(answer="addon")})])
    self.assertEqual(engine.registry.get("Notes").routes["who"](), "official")
    self.assertEqual(engine.registry.get("MyNotes").routes["who"](), "addon")
    self.assertIn("addons.native.notes.api", sys.modules)

def test_start_creates_the_addons_folders(self):
    engine, _ = _engine()
    self.assertTrue((engine.addons_path / "native").is_dir())
    self.assertTrue((engine.addons_path / "link").is_dir())

def test_an_addons_folder_that_cannot_be_made_is_a_warning(self):
    blocker = Path(tempfile.mkdtemp()) / "a-file"
    blocker.write_text("", encoding="utf-8")
    engine, output = _engine(addons_path=blocker / "addons")   # mkdir under a file fails
    self.assertEqual(engine.registry.all(), [])
    self.assertIn("[WARNING]", output)

def test_a_reloaded_addon_keeps_its_origin(self):
    engine, _ = _engine(addons=[("native", "organizer", "Organizer", {})])
    engine.reload_satellite("Organizer")
    self.assertEqual(engine.registry.get("Organizer").origin, "addon")
```

  `ROUTES_API` is `"def routes():\n    return {{'who': lambda: '{answer}'}}\n"`; `MARKING_API`
  defines `routes()` returning `{}`. Each test stops its engine in `tearDown`/`addCleanup` and
  pops any `addons.*` / `satellites.*` modules it created from `sys.modules`.

- [ ] **Step 3: Run them to see them fail.**
  Run: `cd engine && .venv/Scripts/python -m unittest tests.test_addons -v`
  Expected: FAIL (`StarCore` has no `addons_path`, `Satellite` no `origin`).

- [ ] **Step 4: Implement.** `Satellite` takes `origin`. In `_discover_directory`, read the
  manifest first (`read_manifest`); when `self.registry.get(manifest.name)` exists, print
  `[WARNING]: the Satellite in {satellite_dir} is named '{name}', like one already loaded. Skipping.`
  and continue; otherwise build with the origin. `StarCore.__init__` sets `addons_path`;
  `satellite_roots()` returns the four roots; `start()` creates `addons/native` and `addons/link`
  (`mkdir(parents=True, exist_ok=True)`, an `OSError` printed as a warning) and discovers every
  root in order. Comments name no Satellite.

- [ ] **Step 5: Run the new tests, then the whole Engine suite.**
  Run: `cd engine && .venv/Scripts/python -m unittest tests.test_addons -v`, then
  `cd engine && .venv/Scripts/python -m unittest discover -s tests -t .`
  Expected: all PASS. A test that now fails because it relied on the real data dir gets its own
  `STARCORE_DATA_DIR` patch, never a weaker assertion.

- [ ] **Step 6: Commit.**
  `git add engine/starcore/satellite.py engine/starcore/satellite_loader.py engine/starcore/core.py engine/tests/__init__.py engine/tests/test_addons.py`
  `git commit -m "engine: add-on Satellites - discovered from the data dir's addons/native and addons/link after the repository's own, an origin on every Satellite, their modules under addons.*, a name already loaded never loaded twice"`

### Task 2: Origin in the catalog, rediscovery and status

**Files:**
- Modify: `engine/starcore/api/payloads.py:5-25`, `:47-62`
- Modify: `engine/starcore/core.py:296-359` (rediscover), `:377-390` (status)
- Modify: `engine/tests/test_addons.py`
- Modify: `docs/reference/api.md:55-70`, `:117-125`

**Interfaces:**
- Consumes: `satellite.origin`, `StarCore.satellite_roots()` (Task 1).
- Produces: catalog entry key `"origin"`; rediscover pending entries
  `{"name", "type", "origin", "folder"}`; status `satellites.addons: int`.

- [ ] **Step 1: Write the failing tests** (same file, same helper):

```python
def test_the_catalog_entry_says_where_a_satellite_comes_from(self):
    engine, _ = _engine(official=[("native", "notes", "Notes", {})],
                        addons=[("link", "organizer", "Organizer", {})])
    origins = {e["name"]: e["origin"] for e in (describe_satellite(engine, s) for s in engine.registry.all())}
    self.assertEqual(origins, {"Notes": "official", "Organizer": "addon"})

def test_the_origin_is_part_of_the_catalog_revision(self):
    engine, _ = _engine(addons=[("link", "organizer", "Organizer", {})])
    before = catalog_revision(engine)
    engine.registry.get("Organizer").origin = "official"
    self.assertNotEqual(catalog_revision(engine), before)

def test_status_counts_the_addons(self):
    engine, _ = _engine(official=[("native", "notes", "Notes", {})],
                        addons=[("native", "a", "A", {}), ("link", "b", "B", {})])
    self.assertEqual(engine.status()["satellites"],
                     {"total": 3, "native": 2, "link": 1, "addons": 2})

def test_an_addon_added_while_running_is_pending(self):
    engine, _ = _engine()
    _write(engine.addons_path / "link" / "organizer", "Organizer", {})
    result = engine.rediscover()
    self.assertEqual(result["pending"],
                     [{"name": "Organizer", "type": "link", "origin": "addon", "folder": "organizer"}])

def test_an_addon_added_with_a_name_already_loaded_is_an_error_not_pending(self):
    engine, _ = _engine(official=[("native", "notes", "Notes", {})])
    _write(engine.addons_path / "native" / "other", "NOTES", {})
    result = engine.rediscover()
    self.assertEqual(result["pending"], [])
    self.assertEqual([e["folder"] for e in result["errors"]], ["other"])
```

- [ ] **Step 2: Run them to see them fail.**
  Run: `cd engine && .venv/Scripts/python -m unittest tests.test_addons -v`
  Expected: the five new tests FAIL (`KeyError: 'origin'`, no `addons` count).

- [ ] **Step 3: Implement.** `describe_satellite` and the `catalog_revision` entries gain
  `"origin": satellite.origin`. `rediscover` walks `satellite_roots()`; a candidate whose name is
  registered, or already pending, goes to `errors` as
  `{"folder": candidate.name, "error": f"named '{name}', like a Satellite already loaded; it will not load"}`
  (for an earlier pending one: "like another Satellite found"). `status()["satellites"]["addons"]`
  counts `origin == "addon"`.

- [ ] **Step 4: Run the new tests, then the whole Engine suite.** Same commands as Task 1 Step 5. Expected: all PASS.

- [ ] **Step 5: Document.** `docs/reference/api.md`: `"origin": "official"` in the Satellite
  entry example, one sentence saying what it means and where add-ons live; `"origin"` in the
  rediscover example's pending entry.

- [ ] **Step 6: Commit.**
  `git add engine/starcore/api/payloads.py engine/starcore/core.py engine/tests/test_addons.py docs/reference/api.md`
  `git commit -m "engine: a Satellite's origin in its catalog entry, the catalog revision, rediscovery's pending list and the status counts; an add-on named like one already loaded is reported, not pending"`

### Task 3: Mission Control shows add-ons and the warning

**Files:**
- Modify: `mission_control/app.js:1213-1296` (card and list), `:1440-1450` (rediscover message)
- Modify: `mission_control/style.css` (one badge and one notice class, from `tokens.css`)

**Interfaces:**
- Consumes: `satellite.origin`, pending entries' `origin` (Task 2).

- [ ] **Step 1: Implement.** On the web the Satellites page is each Satellite's details. `renderSatelliteList` groups official Satellites as today
  ("Native Satellites", "Link Satellites", filtering on `origin !== "addon"`) and, only when
  there is at least one add-on, a third group "Add-ons" whose head carries the warning (the
  Global Constraints copy) in a notice styled with `--sc-warn`. `renderSatelliteCard` adds a
  `badge badge-addon` "add-on" beside the type badge for an add-on. The rediscover message
  names a pending add-on as "<name> (add-on, unverified)". `badge-addon` follows `.badge-type`
  (outline, no fill); no gradient, no glow.

- [ ] **Step 2: Check the web contract and audio tests still pass.**
  Run: `node --test contracts/ui/tests/web.test.mjs` and
  `node --test mission_control/tests/media.test.mjs mission_control/tests/sleep.test.mjs`
  Expected: PASS.

- [ ] **Step 3: Check it in the browser** on an isolated demo engine: a temp
  `STARCORE_DATA_DIR`, a minimal add-on in its `addons/link/` (manifest only), test accounts,
  never the real configuration. The Satellites page shows the official groups unchanged, the
  Add-ons group with its warning and the card's add-on badge; with no add-on, no Add-ons group.
  Stop the demo engine afterwards.

- [ ] **Step 4: Commit.**
  `git add mission_control/app.js mission_control/style.css`
  `git commit -m "web: the Satellites page shows add-ons in a group of their own with an unverified-code warning and an add-on badge; rediscovery names a pending add-on as one"`

### Task 4: The Android app shows add-ons and the warning

**Files:**
- Modify: `mobile/src/satellites/types.ts:15` (`origin`)
- Modify: `mobile/src/screens/SatellitesListScreen.tsx:94-140`
- Modify: `mobile/__tests__/satellitesListScreen.test.tsx`

**Interfaces:**
- Consumes: catalog `origin` (Task 2).
- Produces: `SatelliteSummary.origin: 'official' | 'addon'`.

- [ ] **Step 1: Write the failing tests:**

```tsx
it('marks an add-on and warns that its code is not verified', async () => {
  __mocks.list.mockResolvedValue([{...satelliteB, origin: 'addon'}]);
  // render as the other tests do
  expect(texts(tree)).toContain('Add-on');
  expect(texts(tree).join(' ')).toMatch(/not verified by StarCore/);
});

it('shows neither the pill nor the warning for an official satellite', async () => {
  __mocks.list.mockResolvedValue([{...satelliteA, origin: 'official'}]);
  // render
  expect(texts(tree)).not.toContain('Add-on');
  expect(texts(tree).join(' ')).not.toMatch(/not verified/);
});
```

- [ ] **Step 2: Run them to see them fail.**
  Run: `cd mobile && npx jest __tests__/satellitesListScreen.test.tsx`
  Expected: the first FAILS (no "Add-on").

- [ ] **Step 3: Implement.** The Satellites list is the app's only per-Satellite details. `origin` on `SatelliteSummary`. On an add-on's card: a pill
  "Add-on" after the name (pill radius, outline in `palette.line`-like token, caption text), and
  under the description the Global Constraints copy in `type.caption` with `palette.warn`.
  Existing fixtures keep working without `origin` (treated as official).

- [ ] **Step 4: Run the Android checks.**
  Run: `cd mobile && npm test`, `npm run typecheck`, `npm run lint`
  Expected: all PASS.

- [ ] **Step 5: Check it on the emulator** (`adb -s emulator-5554`), against the same isolated
  demo engine as Task 3: the add-on's card has the pill and the warning, the official cards are
  unchanged. No new APK is needed for the owner beyond the next release; say so in the changelog.

- [ ] **Step 6: Commit.**
  `git add mobile/src/satellites/types.ts mobile/src/screens/SatellitesListScreen.tsx mobile/__tests__/satellitesListScreen.test.tsx`
  `git commit -m "android: the Satellites list marks an add-on with a pill and warns that its code is not verified, as the web does"`

### Task 5: Documentation

**Files:**
- Modify: `docs/satellites/README.md` ("Types of Satellites", a new "Add-ons" subsection)
- Modify: `docs/guide/deployment.md` ("Runtime data location": the `addons/` folder)
- Modify: `docs/concepts/terminology.md` ("add-on", "official")
- Modify: `CHANGELOG.md` (Unreleased)
- Modify: `docs/project/addons-design.md` (Status: implemented, with the date)

- [ ] **Step 1: Write the docs.** README: where an add-on goes (`<data dir>/addons/native|link/<folder>`,
  the generic defaults per system and `STARCORE_DATA_DIR`), that the nature still comes from the
  folder, that it waits for a restart like any new folder, that a name already loaded wins, its
  package `addons.<type>.<folder>`, and the warning: StarCore does not verify an add-on's code,
  which has the server's rights. Deployment: on a Linux service the folder is under the service's
  data dir and already writable. Terminology: the two words. Changelog: one entry; Android needs
  a new APK to show the warning.

- [ ] **Step 2: Check no Satellite is named in shared code and the Engine suite passes.**
  Run: `cd engine && .venv/Scripts/python -m unittest discover -s tests -t .`
  Expected: PASS (includes `test_client_modularity`).

- [ ] **Step 3: Commit.**
  `git add docs/satellites/README.md docs/guide/deployment.md docs/concepts/terminology.md CHANGELOG.md docs/project/addons-design.md`
  `git commit -m "docs: add-on Satellites - where they go, what origin means, the unverified-code warning; changelog"`

---

# Second part: installing from a .zip, settings and data apart

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An add-on is installed or updated from a `.zip`, dropped in `addons/` or sent from the
Satellites page of both clients. It is unpacked at start into its folder, its zip is kept
intact in `addons/packages/`, and its settings and data are kept in `addons/data/<folder>/`,
apart from its code.

**Architecture:**
- A new Engine module, `addon_packages.py`, checks a zip and unpacks it safely.
- The Engine applies waiting zips in `start()`, before discovery, and lists them in
  rediscovery. It receives one on `POST /api/catalog/addons`.
- Every `Satellite` gains `data_path`; an add-on's `config.toml` lives there.
- Both clients get an **Install add-on** button beside the list.

**Tech Stack:** Python 3 standard library (`zipfile`, `hashlib`, `tomllib`), plain ES modules
(Mission Control), React Native + TypeScript and the existing files module (Android).

**Spec:** `docs/project/addons-design.md`, section "Second step".

## Global Constraints (second part)

- **Folders:**
  - waiting zips: `addons/*.zip`;
  - installed copies: `addons/packages/<folder>.zip`;
  - code: `addons/<type>/<folder>/`;
  - settings and data: `addons/data/<folder>/`;
  - staging: `addons/.staging/`.
- **Marker file** in an unpacked folder: `.starcore-package`, holding the JSON
  `{"package": "<folder>.zip", "sha256": "<hex>"}`.
- **Limits:** `MAX_ENTRIES = 10_000`, `MAX_UNPACKED = 500 * 1024 * 1024`,
  `MAX_UPLOAD = 200 * 1024 * 1024`.
- **Manifest `type`:** read for a zip only; exactly `"native"` or `"link"`.
- **Folder from name:** lower case; every run of characters outside `[a-z0-9_]` becomes `_`;
  leading and trailing `_` are stripped; `addon_` is put in front if it then starts with a
  digit or is empty.
- **When zips change files:** only in `start()`. Never in `load()`, never while running.
- **Official Satellites:** their `data_path` is their own folder; nothing about them changes.
- **Install answer, the same on both clients:**
  - new: `"<name> <version> (<type> add-on) is ready. Restart StarCore to install it."`;
  - when `update` is true: the same, ending `... to update it.`
- **Shared code:** no Satellite named in it or in its comments.
- **Links:** never delete through a link or junction.

## Review Focus (second part)

1. **A development link meets a zip.** A junction or symlink at `addons/<type>/<folder>`, and a
   zip of the same add-on arrives. It is refused as hand-installed before anything is
   touched. Nothing is ever removed through the link: `shutil.rmtree` must never be handed one.
2. **The swap fails on Windows** (a file held open by an editor or antivirus). The installed
   folder is left as it was, the zip stays waiting, and the log says why. The next start
   tries again.
3. **Two zips of the same add-on dropped together.** They are applied oldest modification time
   first, so the newest dropped is the one installed.
4. **An upload cut midway** (the client gone). Its temporary file is removed and nothing waits.
5. **An entry the file system refuses** (a Windows-reserved name such as `CON`, a trailing
   dot). The unpack fails with a `PackageError`, the installed folder is untouched, and
   staging is emptied.

---

### Task 6: Settings and data apart (`data_path`)

**Files:**
- Modify: `engine/starcore/satellite.py`, `engine/starcore/satellite_loader.py`
- Test: `engine/tests/test_addons.py` (new class `DataTest`)

**Interfaces:**
- Produces:
  - `Satellite(..., data_path: Path = None)`, with attribute `satellite.data_path`, which
    defaults to `path`;
  - `addon_data_path(satellite_dir: Path) -> Path` in `satellite.py`, returning
    `satellite_dir.parent.parent / "data" / satellite_dir.name`.

- [ ] **Step 1: Write the failing tests** in `DataTest(AddonsTestCase)`:
  - `test_an_official_satellites_data_path_is_its_folder`:
    `registry.get("Notes").data_path == registry.get("Notes").path`.
  - `test_an_addons_data_path_is_its_own_data_folder`: for the add-on
    `("link", "organizer", "Organizer", {})`,
    `data_path == engine.addons_path / "data" / "organizer"`, and it is a directory.
  - `test_an_addons_config_lives_in_its_data_folder`, with files
    `{"config.default.toml": "answer = 1\n"}`:
    - `config.path == data_path / "config.toml"`;
    - `config.get("answer") == 1`;
    - there is no `config.toml` in the code folder.
  - `test_a_config_in_an_addons_code_folder_is_moved_once`, with files
    `{"config.toml": "answer = 2\n"}`:
    - `config.get("answer") == 2`;
    - the file is in `data_path` and gone from the code folder.
  - `test_disabling_an_addon_is_kept_in_its_data_folder`:
    `engine.set_satellite_enabled("Organizer", False)` writes `enabled = false` into
    `data_path / "config.toml"`.
  - `test_a_reloaded_addon_keeps_its_data_path`.
  - `test_an_addon_folder_name_used_by_the_other_type_is_skipped`: with the add-ons
    `("native", "notes", "A", {})` and `("link", "notes", "B", {})`, only `A` loads, and
    `[WARNING]` is in the output.
- [ ] **Step 2: Run**
  `cd engine && .venv/Scripts/python -m unittest tests.test_addons.DataTest`.
  Expected: FAIL (no `data_path`).
- [ ] **Step 3: Implement.**
  - In `_build_satellite`, for `origin == "addon"`:
    1. `data_path = addon_data_path(satellite_dir)`, then
       `mkdir(parents=True, exist_ok=True)`;
    2. run `runtime_paths.migrate_legacy_file(satellite_dir / "config.toml", data_path / "config.toml")`;
    3. use `data_path / "config.toml"` as the config path. The defaults stay
       `satellite_dir / "config.default.toml"`.
  - Pass `data_path` to `Satellite`.
  - In `_discover_directory`, for an add-on, skip a folder whose name is already used by a
    registered add-on of the other type, with a warning.
- [ ] **Step 4: Run** the same command, then `tests.test_addons`. Expected: OK.
- [ ] **Step 5: Commit**
  `engine: an add-on's settings and data live in addons/data/<folder>, apart from its code (satellite.data_path)`.

### Task 7: Checking and unpacking a zip (`addon_packages.py`)

**Files:**
- Create: `engine/starcore/addon_packages.py`
- Test: `engine/tests/test_addon_packages.py` (zips built in a temp dir with `zipfile`)

**Interfaces:**
- Produces:
  - `class PackageError(Exception)`. Its message is the sentence shown to the owner.
  - `class PackageConflict(PackageError)`: a name or folder already taken (the API answers 409).
  - `@dataclass(frozen=True) class PackageInfo: name: str; version: str; type: str; folder: str; root: str`.
    `root` is the prefix, inside the zip, of the Satellite's folder: `""`, or for example
    `"repo-main/satellite/"`.
  - `folder_for(name: str) -> str`.
  - `inspect(zip_path: Path) -> PackageInfo`. Raises `PackageError`.
  - `unpack(zip_path: Path, info: PackageInfo, target: Path, staging: Path) -> None`.
    Raises `PackageError`.
  - `is_packaged(folder: Path) -> bool`: True if `folder` is a real directory (not a link or
    junction) holding the marker.
  - `MARKER`, `MAX_ENTRIES`, `MAX_UNPACKED`, `MAX_UPLOAD`, with the values in Global
    Constraints.

- [ ] **Step 1: Write the failing tests:**
  - `test_a_satellite_at_the_root_is_found`:
    `inspect(...) == PackageInfo("Organizer", "1.0.0", "link", "organizer", "")`.
  - `test_a_satellite_in_a_subfolder_is_found`: with the entries `repo-main/README.md` and
    `repo-main/satellite/satellite.toml`, `root == "repo-main/satellite/"`.
  - `test_the_folder_comes_from_the_name`:
    - `folder_for("MusicOrganizer") == "musicorganizer"`;
    - `folder_for("My Notes-2") == "my_notes_2"`;
    - `folder_for("2fast") == "addon_2fast"`.
  - One refusal test for each of these, each with `assertRaises(PackageError)`:
    - not a zip (`b"hello"`);
    - no manifest;
    - two manifests;
    - no `type`;
    - `type = "service"`;
    - the entry `/etc/x`;
    - the entry `a/../../x`;
    - the entry `C:/x`;
    - the entry `..\\x`;
    - a link entry (`ZipInfo.external_attr = 0o120777 << 16`);
    - an encrypted entry (`flag_bits |= 0x1`);
    - `MAX_ENTRIES` patched to 3, with 4 entries;
    - `MAX_UNPACKED` patched below the declared sizes.
  - `test_unpack_writes_only_the_satellites_folder`: from a subfolder zip, `target` holds
    `satellite.toml` and `lib/x.py` but not `README.md`, and the marker's `sha256` is the
    zip's.
  - `test_unpack_skips_a_config_toml_at_the_root`.
  - `test_unpack_replaces_an_installed_folder`: an old file in `target` is gone and the new
    one is there.
  - `test_a_failed_unpack_leaves_the_installed_folder`: with `MAX_UNPACKED` patched below the
    real sizes after `inspect`, there is a `PackageError`, `target`'s old files are unchanged,
    and `staging` is empty.
  - `test_is_packaged_is_false_without_the_marker`.
- [ ] **Step 2: Run** `.venv/Scripts/python -m unittest tests.test_addon_packages`.
  Expected: FAIL (no module).
- [ ] **Step 3: Implement.**
  - **Entry names:** read `\` as `/`, then refuse a name that is absolute, has a drive, or
    has a `..` part.
  - **Manifest:** parsed from the zip with `tomllib`. The keys `name`, `version`, `author`,
    `description` and `type` are required, and `folder_for(name)` must be an identifier.
  - **`unpack`:**
    1. stream each entry under `root` into `staging / f"{folder}-{token}"`, counting the real
       bytes against `MAX_UNPACKED`;
    2. write the marker;
    3. rename `target`, if there is one, aside into staging;
    4. rename the new folder to `target`;
    5. remove the old one.
  - **Failures:** any `OSError` becomes a `PackageError`, after the new folder is removed and
    `target` put back.
- [ ] **Step 4: Run** the same command. Expected: OK.
- [ ] **Step 5: Commit** `engine: addon_packages - check an add-on's zip and unpack it safely`.

### Task 8: Waiting zips applied at start, listed by rediscovery

**Files:**
- Modify: `engine/starcore/core.py`
- Test: `engine/tests/test_addons.py`:
  - `_engine(..., zips=())` drops `(file name, files)` zips in `addons/` before start;
  - a new class, `PackagesTest`.

**Interfaces:**
- Consumes: Task 7's `inspect`, `unpack`, `is_packaged`, `PackageError` and `PackageInfo`.
- Produces:
  - `StarCore.check_package(zip_path: Path) -> PackageInfo`. Raises `PackageError`, or
    Task 7's `PackageConflict` when a name or folder is taken.
  - `StarCore.apply_packages() -> None`, called by `start()` after the folders are made and
    before `load()`.
  - Rediscovery's pending entry for a zip:
    `{"name", "type", "origin": "addon", "folder", "package": "<file>.zip", "update": bool}`.
  - A refused zip, in rediscovery's `errors`: `{"folder": "<file>.zip", "error": "..."}`.

- [ ] **Step 1: Write the failing tests:**
  - `test_a_dropped_zip_is_installed_at_start`:
    - `Organizer` loads with origin `addon` and type `link`, from `addons/link/organizer`;
    - `addons/packages/organizer.zip` holds the dropped bytes;
    - the dropped zip is gone.
  - `test_an_update_replaces_the_code_and_keeps_the_data`:
    - after a v1 start, write `answer = 5` in `data/organizer/config.toml`;
    - drop a v2 zip without `old.py`, then call `engine.apply_packages()`;
    - `old.py` is gone, `new.py` is there, `answer = 5` is kept, and
      `packages/organizer.zip` is v2.
  - `test_a_zip_named_like_an_official_satellite_is_refused_and_stays`.
  - `test_a_zip_for_a_hand_installed_folder_is_refused`: the folder's files are unchanged.
  - `test_a_zip_named_like_another_addon_is_refused`.
  - `test_the_newest_of_two_zips_for_one_addon_is_installed` (modification times set with
    `os.utime`).
  - `test_loading_without_starting_applies_no_zip`.
  - `test_a_zip_for_a_linked_folder_is_refused_and_the_link_kept`: the folder is a junction
    (`_winapi.CreateJunction` on Windows, `os.symlink` elsewhere; skipped if neither can be
    made) to a folder outside `addons/`: refused, the link and its target's files intact.
  - `test_a_waiting_zip_is_pending` (`update` false).
  - `test_a_waiting_update_is_pending_as_one` (`update` true).
  - `test_a_bad_waiting_zip_is_an_error`.
- [ ] **Step 2: Run** `tests.test_addons.PackagesTest`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `check_package` raises `PackageConflict` for:
    - a name equal, ignoring case, to an official Satellite's. Read those from the official
      folders' manifests, since the registry is empty before `load()`;
    - a name equal to another add-on folder's manifest name;
    - a target folder that exists and is not `is_packaged`;
    - the same folder name under the other type.
  - `apply_packages` takes `addons/*.zip` oldest first. For each zip:
    1. check it;
    2. `unpack` it into `addons/<type>/<folder>`;
    3. `os.replace` the zip to `packages/<folder>.zip`.

    A refused zip prints a `[WARNING]` and stays where it is.
- [ ] **Step 4: Run** `tests.test_addons` and `tests.test_ui_contract`. Expected: OK.
- [ ] **Step 5: Commit** `engine: waiting add-on zips are unpacked at start and listed by rediscovery`.

### Task 9: `POST /api/catalog/addons`

**Files:**
- Modify: `engine/starcore/api/server.py`, `engine/starcore/core.py`
- Test: `engine/tests/test_addons.py` (new class `UploadTest`, with an engine running Mission
  Control on port 0)

**Interfaces:**
- Consumes: `check_package`, `MAX_UPLOAD`.
- Produces:
  - `ADDONS_ENDPOINT = "/api/catalog/addons"`, listed in `WRITE_ENDPOINTS`.
  - `StarCore.receive_package(path: Path) -> dict`: checks the zip, then moves it to
    `addons/<folder>.zip`, replacing a waiting one.
  - The answer on success (200): `{"name", "version", "type", "folder", "update": bool}`.
  - The answer on failure, `{"error": "..."}`, with:
    - 400 for a bad zip or a cut body;
    - 409 for a `PackageConflict`;
    - 413 over `MAX_UPLOAD`.

- [ ] **Step 1: Write the failing tests:**
  - `test_a_sent_zip_waits_for_a_restart`: 200 with the answer above; `addons/organizer.zip`
    is there; the add-on is not loaded; it is pending in rediscovery.
  - `test_a_bad_zip_is_refused_with_a_sentence`: 400, and nothing is left in `addons/` or
    `.staging/`.
  - `test_a_zip_named_like_an_official_satellite_is_a_conflict`: 409.
  - `test_a_zip_too_large_is_refused`: with `MAX_UPLOAD` patched to 10, 413.
  - `test_get_is_not_allowed`: 405.
  - `test_a_cut_upload_leaves_nothing`: announce 1000 bytes, send 10, close: nothing in
    `addons/` or `.staging/` once the server has given up on the body.
  - `test_a_device_credential_cannot_install`: bootstrap `admin`, then
    `create_device("admin", "media.sync")`; the request gets 403.
- [ ] **Step 2: Run** `tests.test_addons.UploadTest`. Expected: FAIL (404 or 405).
- [ ] **Step 3: Implement.**
  - Stream the body (`RawBody`, `RAW_BODY_TIMEOUT`) into `addons/.staging/upload-<token>.zip`.
  - A cut body or any refusal removes that file.
  - The `name` query value is used only in messages.
- [ ] **Step 4: Run** `tests.test_addons` and `tests.test_api`. Expected: OK.
- [ ] **Step 5: Commit** `engine: POST /api/catalog/addons receives an add-on's zip, checked, to install at the next restart`.

### Task 10: Mission Control - Install add-on

**Files:**
- Modify:
  - `mission_control/index.html`: inside `.rediscover`, add an `Install add-on` button, a
    hidden `<input type="file" accept=".zip,application/zip">`, and a confirmation block with
    the notice, Install and Cancel;
  - `mission_control/app.js`;
  - `mission_control/core.css`, if needed.

**Interfaces:**
- Consumes: Task 9's endpoint and answer; `ADDON_NOTICE`.
- Produces:
  - `describeInstall(status, payload)` in `app.js`, with the copy in Global Constraints;
  - `describeRediscovery` names a zip entry `"<name> (add-on update, unverified)"` when
    `update` is true.

- [ ] **Step 1: Implement.**
  - Picking a file shows the notice and the file's name, with Install and Cancel (no
    `window.confirm`).
  - Install sends
    `fetch(ADDONS_ENDPOINT + "?name=" + ..., {method: "POST", headers: {"Content-Type": "application/zip", Accept: "application/json"}, body: file})`,
    shows `describeInstall` in `#rediscover-result`, then calls `refresh()`.
  - The button is disabled while sending.
- [ ] **Step 2: Verify on the isolated demo** (a headless engine on port 8097, with a scratch
  data dir):
  - a good zip answers "ready, restart";
  - a zip named like an official Satellite shows the 409 sentence;
  - Rediscover lists the waiting one;
  - after a restart, it shows in the Add-ons group.
- [ ] **Step 3: Run**
  `node --test contracts/ui/tests/web.test.mjs mission_control/tests/media.test.mjs mission_control/tests/sleep.test.mjs`.
  Expected: pass.
- [ ] **Step 4: Commit** `web: Install add-on on the Satellites page - a zip sent to wait for the next restart`.

### Task 11: Android - Install add-on

**Files:**
- Create: `mobile/src/satellites/addons.ts`
- Modify: `mobile/src/screens/SatellitesListScreen.tsx`
- Test: `mobile/__tests__/addons.test.ts`, `mobile/__tests__/satellitesListScreen.test.tsx`

**Interfaces:**
- Consumes: `pickFiles`, `uploadFile` and `canUploadFiles` from `src/files`; Task 9's
  endpoint; `ADDON_NOTICE`.
- Produces, in `src/satellites/addons.ts`:
  - `describeInstall(status: number, payload: any): string`;
  - `installUrl(baseUrl: string, fileName: string): string`.

- [ ] **Step 1: Write the failing tests:**
  - `describeInstall` for:
    - 200, new;
    - 200, update;
    - 409 with `error`;
    - 0 without a payload, which gives `"Sending the add-on failed."`.
  - `installUrl("http://h", "a b.zip")` is `"http://h/api/catalog/addons?name=a%20b.zip"`.
  - In the list screen test, with the files module and `Alert.alert` mocked and Install
    pressed:
    - `uploadFile` is called with that URL and an `Authorization` header;
    - the answer's text is shown;
    - there is no button when `canUploadFiles()` is false.
- [ ] **Step 2: Run**
  `cd mobile && npx jest __tests__/addons.test.ts __tests__/satellitesListScreen.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement.**
  - A pill button "Install add-on" under the title, with an accent outline like the screen's
    other controls.
  - Pressing it calls `pickFiles(false)`, then `Alert.alert` with `ADDON_NOTICE` and the file
    name, with Cancel and Install.
  - Install calls `uploadFile` with the session's `Authorization: Bearer`.
  - The answer shows in a line under the button, and the list is reloaded.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck` and `npm run lint`. Expected: pass.
- [ ] **Step 5: Commit** `android: Install add-on on the Satellites list, as the web does`.

### Task 12: Docs, MusicOrganizer, runs

**Files:**
- Modify: `docs/satellites/README.md`, `docs/reference/api.md`, `docs/guide/deployment.md`,
  `CHANGELOG.md`, and `docs/project/addons-design.md` (status: implemented).
- In the separate repository `starcore-music-downloader`, with its own commit, never pushed:
  - `satellite/satellite.toml` gains `type = "link"`;
  - `satellite/satellite.py` keeps its data in `satellite.data_path / "data"` instead of
    `satellite.path / "data"`.

- [ ] **Step 1: Write the docs** listed in the design's "Docs".
- [ ] **Step 2: MusicOrganizer:** make the two changes, run its own tests
  (`scripts/test.ps1`), and commit there.
- [ ] **Step 3: Runs**, from the web demo and from the emulator (with a new release APK):
  - send a zip of MusicOrganizer's repository;
  - check it is installed at restart and its page works;
  - check that an update keeps its settings.
- [ ] **Step 4: Run** the full Engine suite. Expected: OK.
- [ ] **Step 5: Commit** `docs: installing an add-on from a zip, its settings and data apart; changelog`.
