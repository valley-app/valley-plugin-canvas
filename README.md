<p align="center">
  <img src="gallery/icon.svg" width="80" height="80" alt="">
</p>

<h1 align="center">Canvas</h1>

<p align="center">
  Think on an infinite board: lay out text, notes, pictures, web pages and live views from bases as cards, then group and connect them in a JSON Canvas file.
</p>

<p align="center">
  <a href="https://github.com/valley-app"><img src="https://img.shields.io/badge/Valley-core%20plugin-4163e4" alt="Valley core plugin"></a>
  <a href="manifest.json"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fvalley-app%2Fvalley-plugin-canvas%2Fmain%2Fmanifest.json&query=%24.version&label=version&color=4163e4" alt="Version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/valley-app/valley-plugin-canvas?color=4163e4" alt="License"></a>
</p>

<p align="center">
  <a href="https://github.com/valley-app"><img src="https://github.com/valley-app.png?size=56" width="28" height="28" alt="" align="center"></a>&nbsp;
  A plugin for <a href="https://github.com/valley-app">Valley</a> by <a href="https://github.com/valley-app">valley</a>
</p>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="gallery/dark/board.png">
  <img src="gallery/light/board.png" alt="A user journey board with coloured groups, step cards, screen sketches, a note section and labelled connections">
</picture>

## Cards for everything

Add a card from the toolbar at the bottom, double-click the board, or drag a connection into empty space. Text cards take Markdown with headings, lists and checklists, note cards show a note or one of its sections, and media cards show images, video, audio and PDFs in Valley's own viewers. Label a connection to say how two cards relate.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="gallery/dark/moodboard.png">
  <img src="gallery/light/moodboard.png" alt="A moodboard of pictures, colour swatches and type notes, with a group that has its own background">
</picture>

Groups gather cards under a coloured label and can carry a background picture, set with **Set background** as **Cover**, **Keep aspect ratio** or **Repeat**. Cards, groups and connections take one of six preset colours or a **Custom color**.

## Plans that stay current

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="gallery/dark/planning.png">
  <img src="gallery/light/planning.png" alt="A release plan with a note section, a checklist and two live views from bases on the board">
</picture>

A `.base` file on the board shows one of its views, picked with **Choose view**, and follows the notes as they change. A note card can show a single section, such as a list of milestones, so the board holds only what the plan needs.

## Tidy layouts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="gallery/dark/layout.png">
  <img src="gallery/light/layout.png" alt="Every card selected, with the Align menu for aligning, arranging, distributing and matching sizes">
</picture>

Select cards with a click, Shift-click or a marquee, then align, arrange, distribute or match their sizes from **Align** in the selection menu. While you move cards they snap to the grid and to the edges and centres of nearby cards, with guides for the matched points. Shift+1 fits the board to the pane, Shift+2 zooms to the selection, and every change can be undone.

## Your boards

- **Open format.** Every board is a JSON Canvas `.canvas` file in your realm, tab-indented with one card or connection per line, so other JSON Canvas editors read it too.
- **New boards.** **New canvas** on the new tab page creates a board in the current folder; in the file tree's context menu it creates one in the folder you right-clicked.
- **In your notes.** A `.canvas` file embedded in a note shows the board's minimap; a click opens the board.
- **Read-only.** Right-click the board and choose **Read-only** to guard it against accidental edits; **Leave read-only** in the controls turns editing back on.
- **Local by design.** Boards, notes and media stay in your realm. Web page cards load their page from its site.

## Settings

Settings → Canvas:

| Setting | What it does | Default |
| --- | --- | --- |
| **Snap to grid** | Snaps cards to the grid while you move and resize them. | On |
| **Snap to objects** | Snaps moving cards to the edges and centres of nearby cards and shows alignment guides. | On |

Hold Ctrl (macOS) or Alt (elsewhere) while dragging to move a card without snapping.

## Commands

| Command | Shortcut | What it does |
| --- | --- | --- |
| **Canvas: Create new canvas** | — | Creates a new board in the current folder and opens it. |

## JSON Canvas files

```json
{
	"nodes":[
		{"id":"1a2b3c4d5e600021","type":"text","x":40,"y":50,"width":420,"height":130,"text":"## Launch on Friday","color":"3"},
		{"id":"1a2b3c4d5e600024","type":"file","x":600,"y":50,"width":1000,"height":310,"file":"Studio/Tasks.base","subpath":"#Release 2.0"}
	],
	"edges":[
		{"id":"1a2b3c4d5e600026","fromNode":"1a2b3c4d5e600021","fromSide":"right","toNode":"1a2b3c4d5e600024","toSide":"left","label":"tasks"}
	]
}
```

A board is a `.canvas` file with `nodes` (cards and groups) and `edges` (connections); colours `"1"` to `"6"` are the six presets, and a `subpath` picks a note section or a base view.

## Troubleshooting

- **"Could not save the canvas. Your draft is preserved."** Choose **Retry save**. If the file changed on disk meanwhile, **Reload from disk** discards the draft and loads the file as it is now.
- **"This file is not a valid canvas."** The board opens read-only and the file is left untouched; correct its JSON in a text editor and open it again.
- **A card reads "could not be found".** Its file was moved or deleted. The card offers **Swap file…** to point it at another file, and **Create new note** when the missing file was a note.

---

## About this repository

Infinite canvas for JSON Canvas `.canvas` files: text, note, media and web page cards, groups and connections on a pan/zoom board. Board mechanics follow the common JSON Canvas conventions; everything you see uses Valley's design, and file cards are shown by Valley's own viewers.

This repository owns the plugin’s interface, behavior, dependencies, schemas, tests, translations, and compiled releases. It uses Valley manifest API 5 and the injected SDK 8.3.

Valley ships this core plugin as a verified release artifact in its application resources and copies that exact package into the realm's `.valley/plugins/packages/core/canvas/` when the realm opens, replacing the copy whenever the bundled release differs; never edit that copy by hand. Core and external installations run with the same sandbox, permissions, and SDK/IPC contract. Ordinary realm documents and saved plugin data (`.valley/plugins/data/canvas/`) keep their existing locations.

## Installation

Canvas is a core plugin: it ships with Valley and is on in every realm. You can turn it off under Settings → **Plugins**, but not remove it.

## Using the board

### Shortcuts

`Mod` is Cmd on macOS and Ctrl elsewhere.

| Action | Input |
| --- | --- |
| Pan | Scroll (over any card but the focused one); drag with the middle or right button; hold Space and drag; Ctrl-drag on macOS; two fingers on a touch screen |
| Zoom | `Mod`+scroll or pinch; the zoom buttons; smart zoom (two-finger double tap on a Mac trackpad) |
| Zoom to fit / to selection | Shift+1 / Shift+2, or the controls and the selection menu |
| Select | Click; Shift-click adds or removes a card or a connection (Shift-dragging a selected card moves the selection instead); drag on the board for a marquee, Shift-drag to toggle what it covers |
| Select all | `Mod`+A |
| Move | Drag; Shift keeps one axis, which then snaps to nothing; arrow keys move one grid step, Shift+arrow five |
| Duplicate | Drag with Alt (macOS) or Ctrl (elsewhere), toggled live while dragging; `Mod`+D |
| Drag without snapping | Hold Ctrl (macOS) or Alt (elsewhere) |
| Resize | Drag an edge or a corner, from just outside the border to 10 px inside it; only media with a natural shape and groups with a "ratio" background keep their ratio, Shift does not lock the shape, and a Shift resize that ends over the card drops it from the selection, like a Shift-click; double-click the top or bottom edge of a text card to fit its height, a side to the narrowest width that wraps no more |
| Connect | Drag from the dot on a card side; release onto empty space to add a card or a note there; right-click a connection to follow it to its far end, edit its label or remove it |
| Edit | Double-click a card, Enter with one card selected; click a selected connection to edit its label (Enter starts a new line; click away or `Mod`+Enter to finish) |
| Create | Double-click the board for a card; `Mod`-drag a rectangle and pick a kind; right-click the board; drag a button from the bottom toolbar |
| Copy, cut, paste | `Mod`+C, `Mod`+X, `Mod`+V (pastes at the centre of the view) |
| Delete | Delete or Backspace (cards and connections together) |
| Cancel | Escape |

### Mechanics

- A plain wheel pans 93 screen pixels per 100 pixels of delta. Only the focused card scrolls its own content; over any other card the wheel pans the board.
- The view eases to its target (zoom buttons, fit, zoom to selection, zooming with a classic mouse wheel); panning with any wheel, trackpad scrolling and pinching follow at once. Zooming in keeps the point under the pointer, zooming out keeps the centre of the view. A frame that starts less than 0.01 log2 zoom from the target lands on it, so a move that keeps the zoom lands at once.
- Fitting leaves a margin of 10% of the board on each axis and never zooms past 100%. A board reopens where it was left, read-only state included; a new board is fitted, and an empty one opens with the world origin at the centre of the pane. An empty board shows how to start (drag from below or double-click, Space + drag to pan, ⌘ or Ctrl + scroll to zoom) until its first card exists.
- A press becomes a drag once the pointer has moved 5 screen pixels from where it went down; the card then jumps the whole distance. A click on the empty body of an unselected group selects nothing, and a drag there draws a marquee.
- Snap to grid is on by default, so dragged and resized cards land on whole grid steps. Grid snap moves the whole selection by its bounding box, so cards keep their offsets to each other. Object snap aligns the start, centre and end lines of the moving cards with those of cards in view within 15 screen pixels, for dragging, resizing and placing a new card, and draws the matched points.
- The board is promoted to its own compositor layer only while the view moves, so a large board zoomed out is always fully painted, and panning re-renders neither cards nor, until the view crosses a culling cell, connections.
- Opening a board shows every card in view at once; cards that come into view later mount a few per frame, and cards that leave the view unmount at once. While the view zooms, line widths and card chrome follow the zoom in quarter-octave steps and settle on their exact size once the view rests, so a zoom does not restyle the whole board every frame.
- Holding a dragged card, a resize, a connection or a new card near the edge of the pane scrolls the board.
- Editing a card never moves the view, even when the card runs past the pane edge; only when zoomed far out does the board first zoom to the card.
- A marquee selects every card it touches and a group only when it holds the whole group. Groups are always drawn behind cards, larger groups behind smaller ones; connections and their labels run between the two, so a card covers a label; dragged cards come to the front.
- A connection starts and ends at the midpoint of a card side. It leaves each card straight for 7 world units, then bends with control points half the distance out, between 70 and 150 world units. An arrowhead has its tip on the side midpoint and opens outward along the side's normal. A connection stored without sides takes, at each end, the side that the line between the two card centres leaves through (through a corner counts as left or right); it is drawn without an arrow at its start and with one at its end unless the file says otherwise, and new connections leave both ends out of the file.
- A dragged connection snaps to a card or group within 15 world units of the pointer on each axis, at any zoom, and among those to the side whose midpoint is nearest the pointer (ties: bottom, right, left, top). Dropped onto empty space, it offers a new card, a note, and the notes its source note links to; the new card faces back to the source. Dragging a connection moves its nearer end to another card and keeps the selection from before the press. "Follow connection" fits the view to the card at the end whose side midpoint is farther from where the connection was clicked. The toolbar of a selected connection sits 20 screen pixels plus 10 world units above its midpoint.
- Image and video cards take their file's shape, the largest that fits inside the stored size; an audio card the player's height. A link to a YouTube page (youtube.com or youtu.be, bare, `www.` or `m.`, with a path, matched on the URL as typed) opens at 640×360, every other link at 400×400. Several dropped files are sorted by name without extension (equal names keep their order) and laid out ten to a row, 445 world units apart, the first with its top-left on the drop point.
- A file card is titled with its file name, leaving off only a Markdown note's `.md`. A note card's subpath narrows step by step (`#Birds#Bearded tit` is that section inside "Birds"); a heading, ATX or underlined, runs to the next heading of the same or a higher level, and `#^id` shows the one block ending in `^id`. A subpath that matches nothing shows "Unable to find …" instead of the note. Each paragraph of a card aligns by its own script, so right-to-left text starts at the right edge.
- A card whose file is gone offers Create new note (for a `.md` note), Swap file… and Remove, unless the board is read-only. A board's card on itself shows the board's minimap, one level deep.
- Positions and sizes are written as whole numbers (fractions in a file are rounded once it has loaded), cards and connections in a stable field order with both connection sides, so the file stays tidy for other JSON Canvas editors: tab-indented, one card or connection per line, no trailing newline. New cards and connections get ids of 16 lowercase hexadecimal characters. Edits less than 250 ms apart, such as a burst of arrow-key moves, are one undo step.

### Values awaiting live measurement

- Audio card height when the player reports no height (42): a running board's player is itself 42 pixels high, so the fallback cannot be told apart from the player's own height.

## Package

- `manifest.json`: readable English identity, version, and paired `author` / `authorUrl` arrays.
- `config.json`: runtime entry points, permissions, contributions, and storage declarations.
- `src/`: plugin interface.
- `locales/`: English, German, Spanish, French, and Simplified Chinese catalogs.
- `tests/`: package-owned checks using the portable SDK testkit.
- `runtime/`: compiled installation artifact, including the package’s locale catalogs.
- `vendor/`: pinned SDK, testkit, and build-tool archives for independent development.

The package’s `manifest.name` and `manifest.description` catalog entries translate its identity, including while disabled. Missing translations fall back to this package’s English catalog. A plugin never falls back to Valley’s catalog or another plugin’s catalog.

## Development and releases

Use Node 24.19.0 and npm 11.17.0. From this repository, run:

```sh
npm ci
npm run check
```

The check validates types and package boundaries, runs the package tests, and rebuilds `runtime/`. It requires no Valley source checkout. Keep the rebuilt runtime, locale files, dependency lock, and vendored tools with each release. Increment the package and manifest versions together.

Valley release maintainers explicitly import the compiled artifact into the application’s `plugins.lock.json`; building Valley does not build or read this repository. All privileged work uses declared SDK capabilities, authenticated IPC, and explicit grants. Disabling or unloading the plugin releases its subscriptions and resources.

## Workflow integration

Explicit Workflow blocks reuse this package’s published owner commands through the authenticated SDK command bridge. Configure the application window and required targets before running. Schemas and owner identities are pinned; contract changes require reloading the integration. Writes retain existing grants, revision checks, undo behavior and authoritative receipts. Preview and block insertion perform no commands.

## Document automation

Canvas owns the background `canvas:document-inspect`, `canvas:document-read`,
`canvas:document-create` and `canvas:document-edit` commands. They use the injected
realm API and never open or focus a viewer. Inspect returns the required observed
revision, including an owner-issued absence revision for creation. Editing accepts
1–100 operations, validates the complete batch before one guarded write, preserves
unknown JSON fields, and independently reads the saved bytes before returning
`{path, revision, verified: true}`. Dirty editor protection remains in the host.

Read pages select `nodes`, `edges`, `properties`, `preservedNodes`, or
`preservedEdges`; every page requires the same observed revision. Automation is
bounded to 512 KiB documents, 100 items and 64 KiB per page. Stale revisions fail;
lost write acknowledgements remain uncertain and are never replayed by the plugin.

The renderer commands `canvas:edit` and `canvas:properties-edit` also require
`expectedRevision` from `canvas:get`. `canvas:create-observe` observes a specific
unused path before `canvas:create`; creation stays in the background unless
`open: true` is explicitly requested. The New canvas UI prepares this observation
and dispatches the same creation command. Existing background backend commands
provide durable transaction metadata; UI-only inverses remain tied to their owner.
Renderer mutation discovery names the required inspection command and declares
non-replayable recovery. `canvas:open` remains a human action and is unavailable
to autonomous callers until it has an exact viewer target contract.

Mounted Canvas views expose zoom, fit, lock, single-card/connection selection,
clear selection, per-axis pan and fit selection through `viewer:inspect` and
`viewer:control`. Each action requires the observed view revision and exact host
mount identity. Editing, gestures, dialogs, active Properties fields and pending
commits block viewer actions; history, arrangement and multi-selection automation
still require additional owning contracts.

The 2.1.6 Properties fix derives command editability from current document state
and keeps editable inputs mounted across transient saves. A focused field retains
its draft when a concurrent command changes the document; saving an older draft
fails its revision check and preserves the entered value. Persistent view locks
remain local to the addressed copy. Four owner regressions cover command saves
followed by UI editing, overlapping drafts, failure and cancellation, including
the opposite locked copy and unknown document fields. The package has 208 passing
tests; deployed CLI/MCP and Electron acceptance of this fix remains a separate gate.

The 2.1.7 Properties fix shows an unavailable state when its exact source view
closes or is replaced. It never borrows another open copy's selection or rows.
Stored field drafts survive until an explicitly addressed subject returns, and
late reads from the closed view cannot update the replacement. Two additional
owner regressions cover cleanup beside a locked copy, generation replacement,
strict stale-control refusal and retained drafts. The package has 210 passing
tests; clean deployed Electron teardown remains a separate acceptance gate.

The 2.1.8 Properties fix rechecks the exact session, selection, lock, cancellation
and source revision synchronously after the last awaited authorization step and
immediately before the existing guarded write. Command and native blur regressions
first reproduced a saved Width of 260 after its source view closed (fixture Width
200). Five new cases refuse that dispatch, selection changes, cancellation and
generation replacement while preserving the other copy and retained field drafts.
This is owner evidence for pre-dispatch refusal; deployed CLI/MCP and Electron
acceptance, and effects already dispatched before a disconnect, remain separate.

Verification evidence: focused Canvas source tests cover guarded creation, stale
revisions, atomic multi-edits, retained/dirty drafts, unknown JSON fields, bounded
reads, cancellation, owner replacement, lost acknowledgements and independent
readback. Deployed Electron and external CLI/MCP acceptance are separate gates.
Existing workflow adapter contracts are unchanged and are outside this change;
old pinned renderer input schemas do not imply compatibility with required revisions.

The 2.1.9 release rebuilds `runtime/` from the current source. The 2.1.8 runtime
predated the source's editor draft registration, so the host refused every save
from an open Canvas view; 2.1.9 registers each mounted view and saves through it.
A save reads the view's draft revision when it starts and reads it again when only the
view's own state (a press, a closing label editor) moved while the host checked it, so
working on the board during a save no longer stops autosave with an error banner.
A board closed with an unsaved draft and opened again reports that draft as its own,
so the host hands the closed view's hold on the file to it and its saves go through.
Reload from disk discards the draft, clears the error and starts a fresh undo history.
On the selected card the border strips cut through its text, so a press on the inner half of
a side dot starts a connection and a press just inside an edge resizes, as on the outer half.
A media card within a pixel of its file's shape counts as settled, so reopening a board no
longer narrows a 470 × 264 video card to 469 and rewrites the file.

## License

MIT — see [LICENSE](LICENSE).
