# Milestone 5 — Screen editor

## Delivered

- **In-browser editor** (`packages/web/src/editor`): palette (click or drag and drop), canvas with the real live widgets, selection (single, Shift, Ctrl+A), drag to move, eight resize handles, grid snapping (off/5/10/20), arrow-key nudging, align, duplicate, delete, undo/redo (100 steps, a drag is one step), properties panel generated from a widget catalogue, tag autocomplete with unknown-tag warning, screen size/title, new/delete screen, raw JSON tab, dirty tracking with confirmation before losing changes. English and French UI.
- **Widget catalogue** (`widgets/catalog.ts`): palette entry, default size/props and property fields of every widget type; a test fails if a runtime widget is missing from it.
- **Server API**: `PUT /api/v1/screens/:name` (create/update) and `DELETE /api/v1/screens/:name`. Same validation as `openscada validate` (new core export `validateScreen`: schema, unique widget ids, known tags, at most 1000 widgets), safe names, atomic write (temp file + rename), YAML screens refused with an explanation, in-memory project updated immediately, writes logged. Both are refused with 403 on a non-loopback bind until authentication (milestone 6).
- **Core**: `LoadedProject.screenFiles` (screen → file), screen schema `maxItems` on widgets.
- **Docs**: [screen editor guide](../en/screen-editor.md) (FR: [éditeur d'écrans](../fr/editeur-decrans.md)).

## Tested

| Area                                                                                                                                                                                                                                                                                                            | How                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Editing model: snap, add, move (group, clamping, no drift), resize from every handle, align, duplicate, undo/redo, JSON parsing                                                                                                                                                                                 | Vitest (pure functions)      |
| Catalogue covers exactly the runtime widget types                                                                                                                                                                                                                                                               | Vitest                       |
| API: create, update in place, list/read back, reload by the config loader, validation errors with paths, duplicate ids, unknown tags, name mismatch, path-traversal names, unknown properties, invalid JSON, YAML refusal, delete, 403 on non-loopback                                                          | Vitest through a real server |
| Whole flow in Chromium: new screen, add by click and by drag and drop, bind a tag, unknown-tag warning, mouse move with grid snap, resize with a handle, undo/redo, save, file on disk, reload and run the new screen with live data; server-side validation errors shown from the JSON tab and nothing written | Playwright                   |

**Not tested**: touch devices, browsers other than Chromium, concurrent editors, very large screens (hundreds of live widgets), screen readers / keyboard-only use beyond the shortcuts listed.

## Deliberate limitations

- No authentication yet: any local user of a loopback server can edit; saves are logged as `anonymous@<ip>`. Roles come with milestone 6.
- Last write wins (no edit conflict detection); other open pages do not live-reload.
- YAML screens are read-only in the editor; saving rewrites JSON files with the editor's formatting.
- Rectangle layout and the four built-in widgets only; no symbol library, groups, layers, animations or scripting. Plugin widgets need the widget plugin API (later).
