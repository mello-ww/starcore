# StarCore desktop app

Mission Control in a native shell, for Windows. The app shows the web client of a StarCore
server at its own address (`starcore://app/`), holds the session itself, and relays the page's
requests to the server. It is not a third renderer: it draws nothing of its own and claims the
web client's capabilities.

The design is `docs/project/desktop-design.md`; the plan it is built from is
`docs/project/desktop-plan.md`. The app is not released yet.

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

Start the app against an isolated Engine with its own data directory and a test account, and
give the app a profile of its own: `npm start -- --user-data-dir=<a temp folder>`.
