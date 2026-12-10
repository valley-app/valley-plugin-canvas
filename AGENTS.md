# Canvas

Canvas is an infinite board for JSON Canvas `.canvas` files: text, note, media and web page cards, groups and connections.

## Decisions

- Canvas follows Valley's design system. Parity with the reference canvas is limited to board mechanics: zooming, zoomed-out behavior, card sizing and resizing, moving, selecting and connecting cards. Chrome, cards, menus, typography and colours use Valley's design first; file cards (audio, video, PDF, images, Bases and other extensions) render Valley's own embedded viewers through `api.ui.FilePreview`, never a copied reference look. Never name the reference application.
- Board chrome (right-hand controls, the bottom card menu, selection menus) stays pinned to the pane edges and paints and takes input above every card, including host web-page and embed overlays; verify with a web card behind it.
- Chrome has no Settings or Help buttons. The bottom creation toolbar stays icons only; never add visible text labels when fixing its controls or dialogs.
- Note and media pickers keep non-shrinking two-line result rows with contained paths. Click the creation controls and visually verify the rebuilt plugin in the development canvas examples before reporting a UI fix.
- Floating colour palettes declare their own host-widget occlusion bounds, use an opaque theme surface and keep every preset and custom colour clickable above embedded card content.

## Tests

- Replace or remove a test only by its own block, from its `it(` to the next test at the same indent; never cut between two test titles found by search, which are not adjacent in `tests/editorRender.test.tsx` (10 Dec: a cut to a later title deleted 14 unrelated tests). Before committing, `git diff main -- tests/` may remove only lines of the tests you meant to change, and the suite's test count may drop only by the tests you replaced.
