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
