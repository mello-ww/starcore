# StarCore desktop app

Mission Control in a native shell, for Windows. The app shows the web client of a StarCore
server at its own address (`starcore://app/`), holds the session itself, and relays the page's
requests to the server. It is not a third renderer: it draws nothing of its own and claims the
web client's capabilities.

How it works, its rules and its measurements: `docs/reference/desktop.md`. The design is
`docs/project/desktop-design.md`; the plan it is built from is `docs/project/desktop-plan.md`.
The app is not released yet.

## Layout

| Folder | What it holds |
| --- | --- |
| `src/core/` | Every rule that decides something, as plain functions. Imports nothing from Electron. |
| `src/main/` | The shell: wires those rules to Electron. |
| `src/preload/` | The two bridges, one for the app page and one for the shell's own pages. |
| `src/pages/` | The shell's own pages. |
| `tests/` | `node --test` tests of the rules; `tests/e2e/` runs the shell against a stand-in server. |

## Commands

Run them in `desktop/`.

| What | Command |
| --- | --- |
| Install Electron | `npm install` |
| The rules' tests (no Electron needed) | `npm test` |
| The shell against a stand-in server | `npm run e2e` |
| Start the app | `npm start` |
| Build the Windows installer | `npm run dist` (see below) |
| Check the installed app | `node tests/e2e/installed.mjs "<the installed StarCore.exe>"` |
| Check that every page fits a short screen | `npx electron tests/e2e/fit.mjs`, on an isolated Engine (`docs/reference/desktop.md`) |
| Check the system's file dialogs, answered for real | `npx electron tests/e2e/save.mjs` (takes the focus while it runs) |

Start the app against an isolated Engine with its own data directory and a test account, and
give the app a profile of its own: `npm start -- --user-data-dir=<a temp folder>`.

## The installer

`electron-builder.yml` describes it: installed for the signed-in user without elevation,
Mission Control's files shipped beside the app as the copy a load falls back to, and
Electron's fuses closed (no running as plain Node, no Node options or inspector, only the
app's own archive, checked). Developer tools open in an installed app only when it is
started with `--devtools`.

`npm run dist` writes `dist/StarCore Setup <version>.exe` (the builder fetches its own tools on
the first build). It installs silently with `/S`, and `/D=<folder>` (last) picks the folder.
Install it, then run `node tests/e2e/installed.mjs "<the installed StarCore.exe>"`: the
end-to-end run cannot reach the installed executable, whose fuses refuse any code but its
own archive, so this script checks it from outside (`docs/reference/desktop.md`).

The icons come from `assets/mark.svg` (the paths of the Android app's icon):
`npx electron scripts/icons.mjs` writes `assets/icon.ico`, `icon.png`, `tray.ico`,
`tray.png` and `tray@2x.png`.
