# Design: the desktop app on Linux, a Nix package

Status: **approved** by the owner (2026-12-13); nothing is built yet. It
follows [`desktop-design.md`](desktop-design.md), which describes the app and its security
model, and changes none of its rules. These are D5 to D7. No Engine change, no UI contract
change, nothing in Mission Control.

## Intent

The desktop app exists for Windows only. The owner's other computers run NixOS, and the owner
wants the same app there: Mission Control in its shell, the session held by the shell, music
that goes on with the window closed.

The app's design left Linux for later and kept the code ready for it: one small module
(`desktop/src/main/platform.js`) holds what depends on the system. A trial on a NixOS machine
(below) showed that the shell runs there as it is. What is missing is a way to install it, a
few small rules in the shell, and checks that run on Linux.

On NixOS the usual forms of a Linux app (an AppImage, a `.deb`, the folder electron-builder
makes) do not run as they are: a program built elsewhere does not find its libraries. The form
that belongs there is a Nix package.

## Goals

- A Nix package, `starcore-desktop`, built from this repository: a launcher, an entry in the
  session's application menu, the icon. A NixOS machine takes it as a flake input; `nix run`
  starts it without installing.
- The same app as on Windows: the same shell code, relay, bridge and window policy. What
  differs lives in the package and in `platform.js`.
- The session token is kept between runs where the session has a keyring, also on a desktop
  the engine below does not recognise. Where there is none it stays in memory, as designed,
  and the app asks to sign in at each start.
- Started through its launcher, the app opens no port, whatever switch, variable or signal it
  is given.
- The checks run on Linux: the rules' tests, the end-to-end run with and without a keyring,
  and the installed package checked from outside.
- The docs say how to build, install and check it.

## Non-goals (later, each its own piece)

- Other distributions: an AppImage, a `.deb`, a Flatpak (approach C below).
- An executable of the app's own on Linux, with its fuses closed (approach B below).
- macOS, and ARM computers: the package is built and checked on `x86_64-linux` only.
- A NixOS or Home Manager module, a place in nixpkgs, starting with the session, updating
  itself.
- A CI job that builds the flake.
- Answering the system's file dialogs from a script on Linux (`tests/e2e/save.mjs`), and
  comparing frame pacing with a browser from a script (`frames.mjs --edge`): both by hand.

## Anti-goals

- **No rule of the app's design weakened.** In particular a token is never written with the
  plain-text fallback, and nothing listens on a port.
- **No second code path.** No Linux-only call outside `platform.js`; windows, relay and bridge
  have one implementation.
- **Windows does not move.** Every Windows check passes again after the shell's changes, the
  installer included.
- **No dependency added to the shell.** It has none at run time today, which is what lets the
  package copy files and build nothing.
- Nothing from the owner's machines in the flake, the package or the docs: no host name,
  address, path or desktop setup. No Satellite named.

## Approaches considered

- **A. A Nix package that runs the shell on nixpkgs' Electron (chosen).** The package copies
  `desktop/src`, `desktop/assets`, `desktop/package.json` and `mission_control/` into the Nix
  store and adds a launcher that starts nixpkgs' `electron` on them. About thirty lines of
  Nix, nothing to download or compile, and Electron is shared with the machine's other
  Electron apps. It costs three things: Electron's exact version is the one nixpkgs has, not
  the one the Windows build pins; the executable is nixpkgs' own, so its fuses stay open; and
  the app's files are not checked at start, the read-only store stands in for that. The
  section "What the Windows guarantees become" answers each.
- **B. electron-builder inside Nix.** The package would build the same kind of folder as on
  Windows, around nixpkgs' Electron files, and close the fuses in a copy of the executable.
  The guarantees would be the Windows ones. It was set aside because the builder brings
  about 7,600 files of its own dependencies into the build, with a hash of them to keep up
  to date at every change, to defend against a program running as the same user, which the
  app's design already accepts as not defended against. It stays the answer if that changes.
- **C. An AppImage or an archive, run through a compatibility layer** (`appimage-run`,
  `nix-ld`). It goes against the way NixOS works, needs a build machine with Linux or Docker,
  which the development computer does not have, and meets a known limit on recent Ubuntu
  (the engine's sandbox refused for an AppImage). It is the form for other distributions,
  when one is wanted.

Within A, how the app knows it is installed: Electron's own answer (`app.isPackaged`) is
false under nixpkgs' Electron, since it goes by the executable's name. Two ways: a marker of
the shell's own, or the variable Electron reads for this, `ELECTRON_FORCE_IS_PACKAGED`, set
by the launcher. The variable is chosen: 37 packages of nixpkgs do the same, the shell's code
keeps asking Electron one question, and it was measured to work.

## What the trial measured

2026-12-12, the shell at `fcddcad`, not one line changed, on a NixOS 26.11 virtual machine:
Hyprland 0.57 on Wayland, no keyring, drawing in software. Electron 45.4.1 from nixpkgs
(Chromium 156.0.8078.100, Node 24.22.3).

| What | Result |
| --- | --- |
| The rules' tests, run by Electron as plain Node | 73 of 73 |
| The end-to-end run (`tests/e2e/run.mjs`) | 29 of 32. The three failures are one cause: checks 2, 18a and 18 read `tokens.json`, which the shell rightly had not written |
| 2 GB through the upload helper | checksum equal; main process at most 361 MB; 165 progress reports |
| The app's window | a Wayland window of its own (no X11 layer), application id `starcore-desktop` |
| One instance | a second start exits and leaves one window |
| Listening sockets | none |
| The notification area icon | registered with the session's host, with its tooltip and menu; a click reached the app as "open" |
| The session's media controls | the player is published with title and artist; Next and Pause reached the page with the window hidden |
| Music with the window hidden | the audio advanced 5.0 s in 5 s |
| `app.isPackaged` | false |
| The system's encryption | not available; the backend chosen is `basic_text`, which `canEncrypt()` counts as none |
| The pointer's position, the display's refresh rate | not given under Wayland; the compositor sizes the window |

The icon and the media controls were read on the session's bus, not by eye, and with one
desktop shell.

2026-12-13, six questions this design depends on, each answered by a throwaway program on
the same Electron, without a display:

| Question | Answer |
| --- | --- |
| Does `ELECTRON_FORCE_IS_PACKAGED=1` make `app.isPackaged` true? | Yes. `process.resourcesPath` stays Electron's own folder, so the shell cannot find its shipped copy there |
| Can the app close an inspector that `--inspect` opened? | Yes: `inspector.close()` at the top of the entry module, wherever the switch stood on the command line. Without it the port answers |
| And one opened by the switch that waits for a debugger (`--inspect-brk`)? | No: the port listens and no line of the app runs. Only what starts Electron can keep that switch from it |
| Does the signal that opens Node's inspector work here? | Yes: `SIGUSR1` opens one on the loopback address. With a listener of the app's own for that signal, none opens |
| Is a `password-store` switch added at the top of the entry module read in time? | Yes: the backend chosen becomes `gnome_libsecret`. With no keyring behind it, `safeStorage.isEncryptionAvailable()` stays false, so `canEncrypt()` still answers no |
| Which certificate authorities does Electron's Node find? | 236 in the system's store, beside its own 118, with no variable set |

Not measured: a session with a keyring, a second start raising the window that runs, the icon
with other desktop shells, the keyboard's media keys, and frame pacing, which means nothing
on a machine that draws in software.

## Decided

### The pieces

| Piece | Where | What it does |
| --- | --- | --- |
| The flake | `flake.nix`, `flake.lock` at the root | names nixpkgs, exposes the package, a check and a development shell |
| The package | `desktop/package.nix` | copies the app's files, writes the launcher, the menu entry and the icon |
| The shell's rules | `desktop/src/` | where the shipped copy is, no inspector in an installed app, the keyring asked for |
| The checks | `desktop/tests/e2e/` | the end-to-end run follows the shell's rule for tokens and can run another copy of the shell; `installed.mjs` gains its Linux half |

### The package

`desktop/package.nix` is a function nixpkgs' `callPackage` can call, so it also serves a
configuration without flakes. It takes its files with `lib.fileset`: `desktop/src`,
`desktop/assets`, `desktop/package.json`, and `mission_control/` without its `tests/`, as the
Windows installer does. Its store path therefore changes only when one of those changes. Its
version is read from `desktop/package.json`.

What it installs:

```
bin/starcore-desktop                                   the launcher
share/starcore-desktop/app/                            package.json, src/, assets/
share/starcore-desktop/mission_control/                the shipped copy of the web client
share/applications/starcore-desktop.desktop            the menu entry
share/icons/hicolor/512x512/apps/starcore-desktop.png  assets/icon.png
```

The menu entry is named after the window's application id (`starcore-desktop`), so a session
ties the window, the icon and the entry together; it shows the name "StarCore".

The flake at the root has nixpkgs as its one input (the current stable branch, `nixos-26.11`)
and no helper library. It exposes `packages.x86_64-linux.starcore-desktop` (also `default`),
a check that runs the rules' tests inside the build, and a development shell with Electron
on the path for the runs that need a display. `flake.lock` is committed. The `result` link a
build leaves is ignored by Git.

### The launcher

The launcher is a short script. It starts nixpkgs' `electron_45` on
`share/starcore-desktop/app` and:

- sets `ELECTRON_FORCE_IS_PACKAGED=1`, so `app.isPackaged` is true: developer tools open only
  with `--devtools`, as in the Windows installer;
- clears `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `NODE_EXTRA_CA_CERTS`, the variables the
  Windows build's fuses ignore, so one left in the person's environment neither turns the app
  into plain Node, nor loads code into it, nor adds an authority;
- drops from its arguments every switch that opens Node's inspector, in each of its
  spellings. One of them stops the app before its first line (measured), so the shell cannot
  close it from inside: the launcher is the only place.

It adds no switch for Wayland: Electron 45 picks it from the session (measured).

The package names `electron_45`, not `electron`: a nixpkgs that moves its default to another
major version does not move the app silently. The package refuses to evaluate, with a
sentence that says why, when that major version differs from the one `desktop/package.json`
pins. Moving to a new major version is one change in both places.

### What the shell learns

Three rules, wired in `main.js` beside the switches the shell already drops, before the
engine below reads anything. The first and the third are plain functions with their tests;
the second is two calls in `platform.js`, checked from outside (`installed.mjs`).

1. **Where the shipped copy is.** Always the folder `mission_control` beside the app's own
   folder or archive, three levels above `src/main/`. That is true in the repository, in the
   Windows installer (`resources/app.asar` beside `resources/mission_control`) and in the
   package, so `shippedRoot()` loses its question about being packaged and no longer needs
   `process.resourcesPath`.
2. **No inspector in an installed app.** When `app.isPackaged`, the shell takes the signal
   that would open an inspector while the app runs, and closes one that is open at start,
   should a switch have got past the launcher. On Windows the fuses already see to it and
   the rule changes nothing. A development run keeps its inspector.
3. **The keyring.** On Linux, when the command line names no `password-store` and the desktop
   is not one where the engine below picks KWallet, the shell asks for `gnome-libsecret`.
   The next section says why.

`canEncrypt()` stays as it is, and so does everything else in `src/`.

### The keyring

The engine below chooses where its encryption key lives from the desktop's name: KWallet on
KDE, the secret service (libsecret) on the desktops it knows, and a key written in plain text
on any other, which is every compositor without a desktop environment around it. The shell
already counts that last case as no encryption and keeps the token in memory.

On those desktops a keyring can still be there: the secret service is a session service, not
a desktop's. So the shell asks for it. Three cases follow, none of them new code:

| The session | What happens |
| --- | --- |
| A secret service answers | the token is written encrypted, as on Windows; the app stays signed in between runs |
| None answers | `safeStorage.isEncryptionAvailable()` is false, the token stays in memory, the app asks to sign in at each start (measured) |
| One answers but is locked | the keyring asks for its password, as it does for any program |

On a desktop the engine knows, asking changes nothing: it would have picked the same. A
`password-store` switch the person gives wins over the shell's.

Whether a session has a keyring is the person's configuration, not the package's. The
reference says so in general terms.

### What the Windows guarantees become

| On Windows, the installer | In the Nix package |
| --- | --- |
| The executable never runs as plain Node (a fuse) | The launcher clears `ELECTRON_RUN_AS_NODE` |
| `NODE_OPTIONS` and `NODE_EXTRA_CA_CERTS` are ignored (a fuse) | The launcher clears them |
| `--inspect` and its kin are ignored (a fuse) | The launcher drops them; the shell closes an inspector all the same and takes the signal that opens one |
| Only the app's own archive runs, checked at start (two fuses) | The app's files are in the Nix store: read-only, owned by root, at a path that changes with their content. Nothing checks them at start |
| Cookies are encrypted on disk (a fuse) | They are not. No cookie of the server is kept: the shell's requests carry and keep none, the relay drops every `Set-Cookie`, and the session is the shell's |
| `file://` has no extra rights (a fuse) | Electron's default stays. No window of the app ever shows a `file://` address (the window policy) |
| Developer tools only with `--devtools` | The same, through `app.isPackaged` |
| The remote debugging and certificate switches are dropped | The same code |

What the launcher gives holds for an app started through the launcher. A program running as
the same user can start nixpkgs' Electron on the app's folder itself, with any variable or
switch; such a program can also read the keyring. The app's design accepts that on Windows
("Accepted, and why": the same as a browser's profile), and it is accepted here for the same
reason. On Linux one thing is stronger: changing the app's files takes root.

### Electron's version

The Windows build pins an exact Electron (45.6.1 today) and each release takes the current
stable one. On Linux nixpkgs supplies it, and which nixpkgs depends on how the package is
taken:

| How | Which Electron |
| --- | --- |
| A machine's configuration takes the flake and makes its nixpkgs input follow the machine's own (`inputs.nixpkgs.follows`), or calls `package.nix` with its own packages | the `electron_45` of that machine's nixpkgs, shared with its other apps: 45.4.1 on the trial's machine |
| `nix run`, `nix build` and `nix flake check` from the repository, or a machine that does not follow | the one `flake.lock` names |

The README shows the first way, and it is the one recommended: fixes reach the app when the
machine updates nixpkgs, at nixpkgs' pace, as for every other Electron app and the browser on
that machine, and without a StarCore release. `flake.lock` moves at each StarCore release,
with the Linux checks run again, as the Windows pin does.

A nixpkgs that has no `electron_45` any more does not evaluate the package, and nixpkgs' own
message names what is missing.

Accepted: the version reviewed and the version that runs can differ within the major
version. The end-to-end run on the installed files is what says a given Electron holds the
app's rules.

### Certificates

The code that checks a server's certificate does not change. The path that sends bodies
trusts Node's own authorities and the system's store; on the trial's machine Electron's Node
finds that store by itself (236 authorities, no variable set).

Not measured: whether an authority the person added to the system is also taken by the
browser engine's path, which keeps its own list and the user's certificate database. A
server with a certificate from such an authority is the question the app's review left open
on Windows; it stays open here, and a certificate from a public authority is not concerned.

The variables that tell a Linux program where the system's authorities are (`SSL_CERT_FILE`,
`SSL_CERT_DIR`) are the system's configuration, as the store is on Windows: the launcher
leaves them. Whether Electron's Node obeys them is a question for the security review.

### The checks on Linux

| What | How |
| --- | --- |
| The rules' tests | by nixpkgs' Electron as plain Node (nixpkgs' Node.js is not needed); also inside the build, by `nix flake check` |
| The end-to-end run | `tests/e2e/run.mjs` in a graphical session. Its checks about `tokens.json` follow the shell's own rule: where the shell can encrypt, a token for each server is on disk and none in plain text; where it cannot, the file does not exist, the session works all the same, and the token's text is in no file of the profile |
| Both keyring cases | the session as it is, and a session bus of the run's own with a keyring unlocked for it |
| The installed files, from inside | the same run, told to load the shell from the package's folder with `ELECTRON_FORCE_IS_PACKAGED=1`. On Windows the fuses forbid this; here it is the strongest check, and it covers the shipped copy (check 17) in the store's layout. Check 16 follows `app.isPackaged`: the developer tools open in a development run and stay shut in this one |
| The installed app, from outside | `tests/e2e/installed.mjs` through the launcher: not plain Node, `NODE_OPTIONS` ignored, no port with `--inspect`, with `--inspect-brk` (and the app starts all the same), with `--remote-debugging-port` or after the signal, a certificate nobody knows refused with `--ignore-certificate-errors`, Mission Control loaded from the server. Its controls put nixpkgs' Electron, started directly, through the same probes, where each must give the other answer |

`installed.mjs` reads a window's title on Windows to tell the served page from the shipped
one. A Wayland session has no general way to read another program's window, so its Linux half
goes by what the stand-in server sees, and leaves the shipped copy to the run from inside.

`tests/e2e/fit.mjs` (short screens) is not run on Linux: it checks Mission Control's layout,
which does not depend on the system, and it needs a window of the exact size it asks for,
which a tiling compositor does not give.

By hand, the owner's, in a session: the app started from the menu entry, signed in to an
isolated Engine that machine can reach; music with the window closed and the icon's menu; the
keyboard's media keys; a second start while the window is hidden; the system's save and open
dialogs; frame pacing on a machine with a graphics card.

### Known limits on Linux

- Without a keyring the app asks to sign in at each start.
- The notification area icon needs a session that shows such icons. Without one, a window
  closed while music plays is hidden with no icon to bring it back: starting the app again
  shows it, and the session's media controls still pause it.
- Under Wayland the shell cannot know which display the pointer is on, so a window's first
  size is worked out for the first display; a tiling compositor sizes it anyway.
- Where the session names the player (its media controls), it uses the app's name as
  Electron knows it, which is the package's name.
- The fuses stay open and the app's files are not checked at start (above).
- A server whose certificate comes from an authority the person added to the system is not
  checked end to end, as on Windows.

## What done looks like

- On a NixOS machine, `nix build` makes the package from a copy of the repository with
  nothing to download but nixpkgs' Electron, and `nix flake check` passes.
- The launcher opens Mission Control in a Wayland window; the menu entry and its icon show
  in the session's launcher.
- The end-to-end run passes all its checks on the installed files, with and without a
  keyring; `installed.mjs` passes through the launcher, and each of its controls fails where
  it must.
- With a keyring, the app is still signed in after a restart; without one, `tokens.json` is
  never written.
- On Windows: the rules' tests, `npm run e2e`, and the installer built, installed and
  checked with `installed.mjs`, all pass again.
- The modularity guard still passes; no file names a machine of the owner's.

## Left to the builder

- The names: the functions, the variable that tells the end-to-end run where the shell is,
  the flake's check.
- How the rule tells a desktop where the engine picks KWallet, as long as that desktop is
  left to the engine.
- Which of the rules' tests run inside the build: all of them unless one cannot run in the
  build's sandbox, and then it is named.
- Whether the development shell also carries what the keyring run needs.
- How `installed.mjs` splits what depends on the system (starting and stopping a process,
  listing its sockets), in one script.
- How the launcher recognises the inspector's switches, as long as every spelling Electron
  takes is dropped and `installed.mjs` shows it for the one that waits for a debugger.
- The menu entry's category, the package's `meta`.
- What the session's media controls call the player. If it is the package's name and a
  better one is wanted, giving the app a display name must not move the profile folder on
  Windows; otherwise it waits.

## Milestones

1. **D5, the shell on Linux**: the three rules with their tests; in the end-to-end run, the
   token checks, check 16 and the way to load another copy of the shell; then the Windows
   checks again.
2. **D6, the package**: the flake, the package, the launcher, the check inside the build,
   `installed.mjs` on Linux, then every run of "The checks on Linux" on a NixOS machine.
3. **D7, the docs**, then the security review of what is new: the launcher and what gets
   round it, the keyring asked for, the inspector and its signal, the store in place of the
   archive's check, Electron's version left to nixpkgs, the variables that name authorities.

Until the work is pushed, the package is built on a NixOS test machine from the tracked
files, as an archive made by Git, so that ignored files and Windows line endings stay out of
the store; a machine can take it as a flake input only after the push. Each download on the
test machine (the keyring for the run, tools for a check) is asked for first. The runs that
need a display use that machine's graphical session; the checks by hand are the owner's.

## Docs

- `docs/reference/desktop.md`: Windows and Linux; the Nix commands in "Running, testing,
  building"; "Electron's settings" with what the guarantees become; the known limits above;
  the trial's and the build's measurements.
- `desktop/README.md`: the package, how a NixOS configuration takes it (a flake input, one
  line of packages), how a session gets a keyring, in general terms.
- `docs/project/releasing.md`, "The desktop app in a release": nothing is attached for
  Linux, the flake at the release's tag is the package; `flake.lock` moves with each release
  and the Linux checks run again; a new major version of Electron moves `package.json` and
  the package together.
- `docs/project/remaining-work.md` (a new section), `docs/project/roadmap.md`, `CHANGELOG.md`,
  `docs/concepts/architecture.md` and the root `README.md` where they say "Windows".
- `desktop-design.md`: its non-goal about Linux points here.
- `CLAUDE.md` and `AGENTS.md`: the current state and the Linux checks.
