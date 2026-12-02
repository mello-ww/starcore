# Home screen widget (Android)

The Android app ships **one** home screen widget, "StarCore". It shows whichever summary a
Satellite declares in its `ui.json` (`widgets`, [UI contract](ui-contract.md) 1.1) — the same
summaries Home draws — chosen when the widget is placed. Like the rest of the app, it knows
the contract and never a Satellite: a Satellite that declares a widget appears in the choice
with no client code, and the same widget can be placed several times, each showing another.

## Using it

1. Sign in to a server in the app.
2. Long-press the home screen, add the **StarCore** widget.
3. Pick what it shows (the widgets of every enabled Satellite) and, if wanted, **Black and
   white** instead of the app's accent. Long-press the widget later to choose again.

Tapping the widget opens the app. A widget whose Satellite was disabled, or which no longer
declares it, says so and opens the choice again when tapped.

## What it draws

Only the blocks a summary uses, drawn in the widget's own style (true black, made for AMOLED
wallpapers; a glass surface; numbers in Doto, labels in Space Mono, text in Space Grotesk, the
three under the SIL Open Font License, texts in `mobile/android/app/src/main/assets/licenses/`):

| Block | Drawn as |
|---|---|
| `status` | a state dot (the app's tone colours), the label and its `detail` |
| `metric` | label and value; with `max`, a bar of 12 segments. The bar carries severity, not the accent: it is neutral until `warn` or `danger` |
| `field` | label and value |
| `text` | one line |
| `list` | one row per item, with its `tone` as a dot |

Any other block is left out. Rows that do not fit the widget's height are left out from the
bottom.

The text is drawn by the app into images: a launcher inflates a widget in a restricted context,
where a `TextView` never loads an app's own fonts and shows the system's instead. Sizes are in
`sp`, so the text follows the phone's text size, and each image is read aloud as its text. A
change of text or display size shows at the widget's next refresh. Values are formatted and bindings resolved exactly as on the other clients: the Kotlin
code is tested against `contracts/ui/fixtures/formats.json` and `bindings.json`.

In black and white, `warn` and `danger` keep their colour: they mean something. A widget with
a `source` is not supported yet (only those bound to the published state).

## How it reads the server

The app hands the active server's origin and session to the widget's Kotlin package
(`src/widgets/`, `StarCoreWidgetsModule`) when signed in, and the accent when it changes. The
credential is kept sealed with a key in the Android Keystore, as the background backup keeps
its own. Signing out makes the widget forget the server, the credential and everything it read.

A WorkManager job reads `GET /api/satellites` (every Satellite's published state) and
`GET /api/satellites/<name>/ui` for each enabled Satellite whose ui revision changed, then
redraws every widget: every 15 minutes at most (Android's floor for periodic work, on a
network), and once at once when a widget is placed or a server is handed over.

| Situation | The widget shows |
|---|---|
| Nothing read yet | "Waiting for StarCore" |
| The server refuses the session (`401`/`403`) | "Open StarCore to sign in again" |
| The server cannot be reached | the last state, marked "not up to date · 5 min ago" |
| Its Satellite is off, or the widget is no longer declared | "Not available - tap to choose again" |

## Privacy

A widget shows its summary without the app being unlocked: the app lock (biometrics) guards
the app, not the home screen. The person chooses each widget and what it shows, so nothing
appears unasked; the widget is offered for the **home screen only**, never the lock screen,
where anyone holding the phone would read it. The widget stores the summaries' declarations
(the `widgets` of each `ui.json`), never whole documents.

**Known limit:** the widget uses the app's session, which ends after 7 days without the app
being opened. A read-only device credential for widgets (like the backup's capability-limited
one) would lift it; it is an Engine change, not done yet.
