# Screen editor

OpenSCADA ships an in-browser screen editor. Screens stay plain JSON files (`screens/<name>.json`, schema `openscada/screen/v1`): the editor reads and writes exactly those files, so they can still be reviewed, diffed and versioned in git.

## Opening it

- Click **✎ Edit** in the header, or open `/?edit=1`.
- Editing needs the server to accept writes. Until authentication exists (milestone 6) the server only accepts writes when it is bound to a loopback address (`127.0.0.1`); on any other bind the editor opens but **Save is disabled** and a notice explains why. Once roles exist, saving will require the `engineer` role.

## Working in the editor

| Action                  | How                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| Add a widget            | Click it in the palette, or drag it onto the canvas                                       |
| Select                  | Click; **Shift+click** adds or removes; **Ctrl+A** selects all; **Esc** clears            |
| Move                    | Drag (the whole selection moves), or arrow keys (**Shift** = 10 px)                       |
| Resize                  | Drag a handle (single selection), or type x / y / w / h in the properties panel           |
| Bind a tag, set a label | Properties panel; tag fields autocomplete from the project and flag unknown tags          |
| Align                   | Select two or more widgets, then use the align buttons                                    |
| Duplicate / delete      | **Ctrl+D** / **Delete**                                                                   |
| Undo / redo             | **Ctrl+Z** / **Ctrl+Y** (100 steps); a drag is one step                                   |
| Grid                    | Off, 5, 10 or 20 px snap                                                                  |
| Screen size and title   | Properties panel with nothing selected                                                    |
| New / delete screen     | Toolbar. A new screen exists only in the editor until you save it                         |
| Raw JSON                | **JSON** tab: edit the whole document, **Apply JSON** to bring it back to the design view |
| Save                    | **Ctrl+S** or **Save**                                                                    |

The widgets on the canvas are the real runtime widgets showing live data (clicks are captured by the editor, so values cannot be written from the canvas). Unsaved changes are flagged, and leaving the editor, switching screen or closing the tab asks for confirmation.

## What the server checks on save

`PUT /api/v1/screens/<name>` validates the document with the same JSON Schema and rules as `openscada validate` and **writes nothing if anything fails**; the editor lists every problem:

- schema (`openscada/screen/v1`, sizes, widget geometry, no unknown properties; at most 1000 widgets);
- the name in the URL equals `name` in the document, and is a safe name (letters, digits, `_ . -`; never a path);
- widget ids are unique;
- every `props.tag` / `props.tags[]` exists in the project.

The file is written atomically (temporary file, then rename) as indented JSON, so a crash cannot leave a half-written screen. The running server picks the change up immediately: the next load of that screen shows the new version. `DELETE /api/v1/screens/<name>` removes the screen and its file.

## Limits (milestone 5)

- **No authentication, no per-user audit**: saves are logged as `anonymous@<ip>`. Roles arrive with milestone 6.
- **Last write wins.** Two people editing the same screen are not detected; the second save overwrites the first. Already-open runtime pages do not refresh by themselves; they show the new screen when reloaded or re-selected.
- **YAML screens are read-only in the editor.** A screen defined in a `.yaml` file can be displayed but not saved from the editor (the server says so); convert it to JSON first. Saving a JSON screen rewrites the file formatted by the editor, so hand-made formatting is not preserved.
- Rectangle layout only: no free drawing, symbols/P&ID library, groups, layers, animations, or per-widget scripting yet. Widget types are the four built-in ones (value, indicator, trend, alarm table); plugin widgets arrive with the widget plugin API.
- Not tested on touch screens, other browsers than Chromium, or screens with hundreds of live widgets.
