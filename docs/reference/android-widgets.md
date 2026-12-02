# Home screen widgets (Android)

The Android app ships **one** home screen widget, "StarCore". It shows whichever home screen
widget a Satellite declares in its own `android_widgets.json`, chosen when the widget is
placed. These widgets belong to the phone's home screen only: they are not part of the UI
contract, and neither Mission Control nor the app's own pages read them (Home keeps the
contract's `widgets`). Like the rest of the app, the widget knows the file's format and never
a Satellite: a Satellite that declares one appears in the choice with no client code, and the
same widget can be placed several times, each showing another.

Design: `docs/project/android-widgets-design.md`.

## Using it

1. Sign in to a server in the app.
2. Long-press the home screen, add the **StarCore** widget.
3. Pick what it shows and, if wanted, **Black and white** instead of the app's accent.
   Long-press the widget later to choose again.

Tapping the widget opens the app. A widget whose Satellite was disabled, or which no longer
declares it, says so and opens the choice again when tapped.

## Declaring widgets: `android_widgets.json`

A Satellite puts the file beside its `ui.json`:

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

- **`contract`**: `starcore.android-widgets/1`.
- **`widgets`**: at most 8, each with an `id` (lower case letters, digits, `-` or `_`), unique
  in the file.
- **`from`**: the id of one of the Satellite's `ui.json` widgets, whose title, icon, source and
  blocks it takes, so a summary shown on Home sits on the phone without being written twice.
  With `from`, a widget may add only `title` and `layout`.
- **`title`**, **`icon`** (the shared set or the Satellite's own `[icons]`; only own icons are
  drawn on the phone, they come with their paths), **`source`** (`{route}`, a GET of one of the
  Satellite's own routes, as a contract widget's), **`blocks`**: the contract's blocks
  `status`, `metric`, `field`, `text` and `list`, checked by the same rules, plus `dots`.
  Without `source`, bindings read the Satellite's published state.
- **`layout`**: `card` (the default), `round` or `pill`: see "Forms".
- **`dots`** (this file only): `values`, a binding to a list of numbers, oldest first (at most
  371, 53 weeks, are drawn); `max`, the level drawn at full brightness (the highest value
  without it); `rows`, 1 to 7 (7 by default). A negative value or one that is not a number is
  an unlit dot.
- The file is at most 64 KB. It is read and checked when the Satellite is loaded or
  rediscovered, never run; a refused file leaves the Satellite working without home screen
  widgets, and its reason is logged and listed by the endpoint below.

## Forms

Everything is drawn in the widget's own style: true black, made for AMOLED wallpapers; a glass
surface; numbers in Doto, labels in Space Mono, text in Space Grotesk (the three under the SIL
Open Font License, texts in `mobile/android/app/src/main/assets/licenses/`). The accent marks
what a widget is about (a ring's arc, dots, a status's dot when all is well); `warn` and
`danger` keep their colours, in black and white too. A metric's bar carries severity, not the
accent: it is neutral until `warn` or `danger`.

| Form | Drawn as | Made for |
|---|---|---|
| `card` | A header (the first `status` block's label large with its dot, else the title, with the first metric's value when the card is narrow). Two or three consecutive metrics side by side, each with a thin bar, when the card is 4 cells wide or more; else one per line, a thicker bar above its label and value, a `field` that follows it at its right. A `list` is one line of dot chips; `dots` fill the width, the newest at the right. | 2 x 2 to 5 x 3 |
| `round` | A round glass: with a `metric` that has a `max`, an arc on a dotted track, its label above its value and the next `field` or `text` under it; without one, the icon above the first value, large, and its label under it. | 2 x 2 |
| `pill` | One row on a fully rounded glass: the first block's dot or icon, label and value, the next `field`'s value at its end; a thin bar under a metric with a `max`. | 2 x 1 to 5 x 1 |

Blocks a form has no room for are left out from the bottom. Values are formatted and bindings
resolved exactly as on the other clients: the Kotlin code is tested against
`contracts/ui/fixtures/formats.json` and `bindings.json`.

The text is drawn by the app into images: a launcher inflates a widget in a restricted context,
where a `TextView` never loads an app's own fonts and shows the system's instead. Sizes are in
`sp`, so the text follows the phone's text size, and each image is read aloud as its text. A
change of text or display size shows at the widget's next refresh.

## How it reads the server

`GET /api/android-widgets` answers, for every enabled Satellite with a valid file, its name,
title, icons, its widgets (`from` resolved) and its published state:
`{satellites: [{name, title, icon_name, icon, icons, widgets, state}], refused: [{name, error}]}`.

The widget reads it with a **device credential of its own**: signed in, the app asks for one
(`POST /api/auth/devices {"capability": "android-widgets", "device_name"}`, a full session
only) when the widget holds none for this server, or the one it held was refused, and hands it
over with the server's origin; the widget keeps it sealed with a key in the Android Keystore,
as the background backup keeps its own. That credential reaches, with GET only, this endpoint
and the `source` route of each declared widget of an enabled Satellite - its path and exactly
its query, none when it declares none (a `{binding}` stands for one or more characters of one
path segment or one query value, never for a segment the Core itself answers: `ui`, `assets`,
`enable`, `disable`, `reload`) - checked against the declarations of the moment, and nothing
else. It never expires; it is listed with the sessions, and revoked there or when signing out,
when the widget forgets the server, the credential and everything it read. Removing the server
from the app makes the widget forget it too; its credential then stays in the server's list
until it is revoked there.

A WorkManager job reads the endpoint, then the `source` of each placed widget that has one,
and redraws every widget: every 15 minutes at most (Android's floor for periodic work, on a
network), and once at once when a widget is placed or a credential is handed over.

| Situation | The widget shows |
|---|---|
| Nothing read yet | "Waiting for StarCore" |
| The credential is refused (`401`/`403`) | "Open StarCore to sign in again" |
| The server has as many devices as it allows | "StarCore allows no more devices" |
| The server cannot be reached | the last state, marked "not up to date · 5 min ago" |
| Its Satellite is off, or the widget is no longer declared | "Not available - tap to choose again" |

## Privacy

A widget shows its summary without the app being unlocked: the app lock (biometrics) guards
the app, not the home screen. The person chooses each widget and what it shows, so nothing
appears unasked; the widget is offered for the **home screen only**, never the lock screen,
where anyone holding the phone would read it. Its credential reads only the home screen
widgets' endpoint and their sources, never the app's pages, settings or files.

What that is: the published state of every Satellite that declares widgets, and each declared
source's answer; the phone keeps the last one in the app's private storage. So a `source`
should name a route that answers what the widget shows, not more.

**Known limits.** The widget follows the server the app has open: opening another replaces its
credential, and the one on the server left behind stays in that server's device list, unused,
until it is revoked there. Revoking the phone's session in the list does not revoke its widget
credential, a line of its own. Security review: `docs/project/android-widgets-design.md`.
