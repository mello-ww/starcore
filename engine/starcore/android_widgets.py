"""A Satellite's home screen widgets, for the Android app's widget (docs/reference/android-widgets.md).

A Satellite may ship an `android_widgets.json` beside its `ui.json`: the widgets the phone's
home screen offers. They are not part of the UI contract: Mission Control and the app's own
pages never read them. The file reuses the contract's grammar - its blocks, bindings, routes
and icons, checked by `ui_contract.validate_widget` - plus a form for each widget (`layout`)
and a `dots` block of its own.

Like `ui.json`, the file is only read and validated, never run, when the Satellite is loaded
or rediscovered. A refused file leaves the Satellite working, without home screen widgets.
"""

from pathlib import Path
import json
import re

from . import ui_contract

FILENAME = "android_widgets.json"
CONTRACT = "starcore.android-widgets/1"
# the kind of device credential limited to the home screen widgets (POST /api/auth/devices)
DEVICE_KIND = "android-widgets"
LIMITS = {"widgets": 8, "file_bytes": 64 * 1024, "dots_values": 371, "dots_rows": 7}
LAYOUTS = ("card", "round", "pill")
BLOCK_TYPES = {"status", "metric", "field", "text", "list", "dots"}
WIDGET_KEYS = {"id", "from", "title", "icon", "layout", "source", "blocks"}
FROM_KEYS = {"id", "from", "title", "layout"}
DOTS_KEYS = {"type", "values", "max", "rows"}
BINDING_SEGMENT = re.compile(r"\{[^{}]*\}")


class AndroidWidgets:
    """What a Satellite's android_widgets.json resolved to at its last (re)discovery: its
    widgets, `from` resolved, or the reason it was refused."""

    def __init__(self, widgets: list = None, error: str = None):
        self.widgets = widgets
        self.error = error


def load(satellite_dir: Path, satellite_name: str, ui, own_icons=()):
    """The AndroidWidgets of a Satellite directory, or None when it has none. `ui` is the
    Satellite's UiDefinition (or None), which `from` reads; `own_icons` its own icons."""
    path = Path(satellite_dir) / FILENAME
    if not path.is_file():
        return None
    try:
        document = _read(path)
        errors = validate(document, _ui_document(ui), own_icons)
        if errors:
            more = f" (and {len(errors) - 1} more)" if len(errors) > 1 else ""
            raise ValueError(f"is invalid: {errors[0]}{more}")
        widgets = resolve(document, _ui_document(ui))
    except ValueError as error:
        return _refused(f"{FILENAME} {error}", satellite_name)
    except Exception as error:
        # a file is never a reason for its Satellite, or the Engine, not to load
        print(f"[WARNING]: {FILENAME} of satellite '{satellite_name}' could not be checked: {error!r}")
        return _refused(f"{FILENAME} could not be checked: a value in it is not of the kind its place takes",
                        satellite_name)
    return AndroidWidgets(widgets=widgets)


def _refused(message: str, satellite_name: str):
    print(f"[WARNING]: {message} (satellite '{satellite_name}'). Its home screen widgets are not offered.")
    return AndroidWidgets(error=message)


def _read(path: Path):
    try:
        raw = path.read_bytes()
    except OSError as error:
        raise ValueError(f"could not be read ({error.strerror or error})")
    if len(raw) > LIMITS["file_bytes"]:
        raise ValueError(f"is larger than {LIMITS['file_bytes'] // 1024} KB")
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"is not valid JSON ({error})")


def _ui_document(ui):
    """The Satellite's valid ui.json document, or None."""
    if not ui or getattr(ui, "error", None) or getattr(ui, "document", None) is None:
        return None
    return ui.document


def _ui_widget(ui_document, widget_id):
    for widget in (ui_document or {}).get("widgets", []) or []:
        if isinstance(widget, dict) and widget.get("id") == widget_id:
            return widget
    return None


def validate(document, ui_document=None, own_icons=()) -> list:
    """Every problem with a file, as "where: what" strings; [] if valid."""
    if not isinstance(document, dict):
        return ["the file must be an object"]
    errors = []
    if document.get("contract") != CONTRACT:
        return [f"contract: must be \"{CONTRACT}\""]
    errors += _unknown_keys("", document, {"contract", "widgets"})
    widgets = document.get("widgets")
    if not isinstance(widgets, list):
        return errors + ["widgets: must be a list"]
    if len(widgets) > LIMITS["widgets"]:
        errors.append(f"widgets: at most {LIMITS['widgets']} widgets")
    icons = ui_contract.ICONS | set(own_icons)
    ids = set()
    for index, widget in enumerate(widgets):
        where = f"widgets[{index}]"
        if not isinstance(widget, dict):
            errors.append(f"{where}: must be an object")
            continue
        widget_id = widget.get("id")
        if not isinstance(widget_id, str) or not ui_contract.PAGE_ID.match(widget_id):
            errors.append(f"{where}: needs an 'id' (lower case letters, digits, '-' or '_')")
        elif widget_id in ids:
            errors.append(f"{where}: duplicate id {widget_id!r}")
        else:
            ids.add(widget_id)
        if "title" in widget and (not isinstance(widget["title"], str) or not widget["title"].strip()):
            errors.append(f"{where}.title: must be text")
        if "layout" in widget and widget["layout"] not in LAYOUTS:
            errors.append(f"{where}.layout: must be one of {', '.join(LAYOUTS)}")
        if "from" in widget:
            errors += _check_from(where, widget, ui_document)
            continue
        errors += _unknown_keys(where, widget, WIDGET_KEYS - {"from"})
        if "icon" in widget and (not isinstance(widget["icon"], str) or widget["icon"] not in icons):
            errors.append(f"{where}.icon: unknown icon {widget['icon']!r}")
        errors += _check_blocks(where, widget, own_icons)
    return errors


def _check_from(where: str, widget: dict, ui_document) -> list:
    errors = [f"{where}: {key!r} comes from the ui.json widget named by 'from'"
              for key in widget if key not in FROM_KEYS and not key.startswith("_")]
    if ui_document is None:
        errors.append(f"{where}.from: the Satellite's ui.json is missing or refused")
    elif _ui_widget(ui_document, widget["from"]) is None:
        errors.append(f"{where}.from: the ui.json has no widget {widget['from']!r}")
    return errors


def _check_blocks(where: str, widget: dict, own_icons) -> list:
    blocks = widget.get("blocks")
    if not isinstance(blocks, list):
        return [f"{where}.blocks: must be a list"]
    refused = [f"{where}.blocks[{index}]: a home screen widget draws {', '.join(sorted(BLOCK_TYPES))}, "
               f"not {block.get('type')!r}"
               for index, block in enumerate(blocks)
               if isinstance(block, dict)
               and (not isinstance(block.get("type"), str) or block["type"] not in BLOCK_TYPES)]
    if refused:
        return refused
    scoped = {key: widget[key] for key in ("source", "blocks") if key in widget}
    return ui_contract.validate_widget(scoped, where, own_icons, {"dots": _check_dots})


def _check_dots(where: str, block: dict) -> list:
    """{type: dots, values, max?, rows?}: a grid of dots whose brightness is a level."""
    errors = _unknown_keys(where, block, DOTS_KEYS | ui_contract.COMMON_BLOCK_KEYS)
    if "values" not in block:
        errors.append(f"{where}: dots needs 'values'")
    elif not isinstance(block["values"], str) or not ui_contract.is_binding(block["values"]):
        errors.append(f"{where}.values: must be a binding to a list of numbers")
    if "max" in block:
        value = block["max"]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
            errors.append(f"{where}.max: must be a number above 0")
    if "rows" in block:
        value = block["rows"]
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= LIMITS["dots_rows"]:
            errors.append(f"{where}.rows: must be a whole number from 1 to {LIMITS['dots_rows']}")
    return errors


def _unknown_keys(where: str, value: dict, known: set) -> list:
    return [f"{where or 'file'}: unknown key {key!r}" for key in value
            if key not in known and not key.startswith("_")]


def resolve(document: dict, ui_document=None) -> list:
    """The widgets of a valid file, each with its layout and with `from` replaced by the ui.json
    widget's title, icon, source and blocks (its own title kept when it has one)."""
    widgets = []
    for widget in document["widgets"]:
        if "from" in widget:
            source = _ui_widget(ui_document, widget["from"])
            resolved = {"id": widget["id"]}
            resolved.update({key: source[key] for key in ("title", "icon", "source", "blocks") if key in source})
            if "title" in widget:
                resolved["title"] = widget["title"]
        else:
            resolved = {key: value for key, value in widget.items() if not key.startswith("_")}
        resolved["layout"] = widget.get("layout", "card")
        widgets.append(resolved)
    return widgets


def source_routes(widgets) -> list:
    """The route template of each widget's own source, query included, for a Satellite's
    AndroidWidgets or None."""
    routes = []
    for widget in (widgets.widgets if widgets is not None and widgets.widgets else []):
        source = widget.get("source")
        if isinstance(source, dict) and isinstance(source.get("route"), str):
            routes.append(source["route"])
    return routes


def request_matches(template: str, segments: list, query: str) -> bool:
    """Whether a request (its path segments below the Satellite and its raw query string) is the
    one a source's route template names: the path as route_matches says, and exactly the
    template's query - none when it has none - with as many parameters, in its order, each
    `{binding}` standing for one or more characters other than '&'."""
    path, _, template_query = template.partition("?")
    if not route_matches(path, segments):
        return False
    if not template_query:
        return query == ""
    parts, sent = _parts(template_query, "&"), query.split("&")
    return len(parts) == len(sent) and all(_fits(literals, text) for literals, text in zip(parts, sent))


def route_matches(template: str, segments: list) -> bool:
    """Whether a request's path segments (below the Satellite) are those of a route template:
    as many segments, each `{binding}` standing for one or more characters other than '/'."""
    parts = _parts(template, "/")
    return len(parts) == len(segments) and all(
        "/" not in segment and _fits(literals, segment) for literals, segment in zip(parts, segments))


def _parts(template: str, separator: str) -> list:
    """A template cut at each `separator` outside a binding: for each part, the texts written
    around its bindings, in order (one more than it has bindings)."""
    parts, index = [[""]], 0

    def written(text: str):
        first, *others = text.split(separator)
        parts[-1][-1] += first
        parts.extend([other] for other in others)

    for binding in BINDING_SEGMENT.finditer(template):
        written(template[index:binding.start()])
        parts[-1].append("")
        index = binding.end()
    written(template[index:])
    return parts


def _fits(literals: list, text: str) -> bool:
    """Whether `text` is those literals with one or more characters between each two. Every
    literal is looked for once, at its first place after the one before it: the time taken
    grows with the text's length, never with a power of it, whatever a request sends."""
    first, last = literals[0], literals[-1]
    if len(literals) == 1:
        return text == first
    if len(text) < len(first) + len(last) or not text.startswith(first) or not text.endswith(last):
        return False
    position, end = len(first), len(text) - len(last)
    for literal in literals[1:-1]:
        found = text.find(literal, position + 1, end)
        if found < 0:
            return False
        position = found + len(literal)
    return position < end
