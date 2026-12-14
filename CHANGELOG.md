# Changelog

## Unreleased
- Renamed the app to trupperMD (display name, page title, README, package scope `@truppermd/*`, storage keys
  `truppermd.*`, database file `truppermd.sqlite`, Docker/test identifiers) and switched the logo and favicon to the
  Trupeer mark (light and dark variants). Existing browser state saved under the old `inkshot.*` keys is not carried over.
- Trupeer design language for the app chrome (`apps/web/src/trupeer.css`): beige shell with a white rounded content
  panel, near-black primary buttons, 12/16/24 px radii, serif titles, soft grey secondary actions, hairline `#ece8e0`
  borders and a beige active-nav pill. The document surface and the PDF are unchanged.
- Light is now the default theme and the OS colour scheme is ignored; the user switches Light/Dark from the top bar
  and the choice is remembered. The "System" option is gone (older stored values fall back to light).
- Code-review hardening pass (all findings triaged; skipped ones are noted in the review notes):
  - Export worker no longer dies on a database error; lost leases abort the render; permanent errors are not retried;
    Chromium launch/page creation has a deadline; missing export files return 410; shared export files are never
    deleted while another job references them.
  - Print page: CSS strings escape `<`, and the page is served with a script-blocking CSP.
  - Resource limits: shared zip-bomb budget per import, bounded image-decode concurrency, memory-only preview raster
    cache, tmp-file sweep, lazy streaming of zip exports, bounded raster parallelism.
  - Markdown: bounded block matching (no n×m blow-up), parsers built once, image URL rewrite targets the destination.
  - Edits schema: v1 migration defaults, typed unsupported-version error, unique annotation ids.
  - Saves: "Keep mine" really saves, takeover with unsaved edits raises a conflict instead of discarding them, followers
    never touch the leader's draft, fence-aware markdown clean-up, backoff honours Retry-After.
  - Editor: image controls follow read-only/edit mode, a11y observer is O(added nodes), duplicate-image scan only on
    image changes, `Keys`/`Button` import cycle removed (`ui/platform.ts`).
  - Annotator: click on empty canvas deselects, draw tools work over existing shapes, crop ratio lock survives image
    edges, gestures cancel on Escape/Delete/undo, no-op text edits add no undo step, safe-button focus in confirms.
  - App shell: history preview reachable on small screens, drawer focus management, valid ARIA for history and
    bookmarks, tab/keyboard focus restoration, dark-theme fixes, Home page has a level-one heading.
  - Tooling: `noUnusedLocals`/`noUnusedParameters` on, dead exports removed, no import cycles (checked by script).
- Sidebar: resizable (drag the edge, ←/→ keys, double-click resets; 200–520 px, remembered), icon-only Files / Search /
  Bookmarks tabs (Obsidian-style), and a cleaner search panel (focus ring, snippet rails, count pills, theme-aware).
- Download Markdown, a zip with images (annotations/crops/redactions baked in, re-importable), or all documents.
- Search across documents (ranked, snippets) and find inside a document (⌘F, ⌘⇧F).
- Tabs: drag to reorder, Alt+Shift+arrows, Alt+1–9 / Alt+Shift+[ ] / Alt+W shortcuts, per-tab undo history that survives
  switching tabs (history is re-hydrated against each editor's schema).
- Responsive layout (drawer sidebar, overlay side panels, compact top bar, coarse-pointer targets).
- Accessibility pass: skip link, landmarks, ARIA names for Crepe table/code controls, list semantics, focus rings,
  AA contrast (app-only `--ink-3` override, lighter dark `--ink-3`), accessible shortcuts list; axe audits in e2e.
- Fixed: on the first heading of a document the first Home press did nothing (the caret was parked before the
  "# " marker), so a following Enter split the heading at the old position. Home now goes to the text start.
- Added a Dockerfile (untested) and tests: bundle, search, tab logic, workspace, responsive, a11y, dark-mode PDF.
- Annotator: rubber-band multi-select on empty canvas, Shift-click to add/remove, ⌘A; the group moves, nudges,
  restyles, reorders, duplicates and deletes as one undo step. ⌘C / ⌘X / ⌘V copy annotations (also between
  screenshots; pasted copies get fresh ids, a growing offset and renumbered step badges).
- Per-image display width: size menu (25/50/75/100 %) and a drag handle on the image. Stored as an optional
  `displayWidth` fraction in the image edits (versioned, restorable, ignored by the raster cache key) and applied to
  the PDF figure box as well.
- Export a page range ("Select pages…", e.g. `1-3,5`): validated and canonicalised on both sides, part of the export
  dedupe hash, rendered with Chromium page ranges (footer keeps the real "page / total"); a range past the end fails
  with a clear message.
- Raster cache is bounded (`RASTER_CACHE_MB`, default 512) with least-recently-used eviction at startup and every
  10 minutes; export retention is configurable (`EXPORT_RETENTION_DAYS`, default 7).
- README brought up to date (tests, features, configuration, limitations).
- Dark mode (VS Code Dark+) and light mode: top-bar menu with Light / Dark / System, remembered, applied before
  first paint (no flash) and live-following the OS in System. PDF exports always stay light.
- Links: select text and press Cmd/Ctrl+K (or use the toolbar) to add one; Cmd/Ctrl+click opens it in a new tab
  (a plain click in Reading view, or on the URL in the link preview, opens it too). Only http(s)/mailto/tel open,
  bare domains get https://, `javascript:` and other schemes never open.
- Tabs: open several documents at once in an Obsidian-style tab strip. Opening a document from the sidebar (or
  creating, duplicating, importing) opens/activates its tab; × or middle-click closes; right-click for “Close others”;
  tabs persist across reloads, remember their scroll position, and close themselves when the document is deleted.
- Fixed: the table “+” buttons (add row / add column) did nothing when clicked. Invisible row/column
  grips overlapped the button's outer half and swallowed the click, and the button forgot its target
  as soon as the pointer drifted more than 8 px off the border on its way there. Hidden handles no
  longer catch clicks, and the “+” now stays alive in a small zone around it.
- Block drag & drop feels immediate: the ⠿ handle and the drop line no longer trail the pointer. The
  hover lookup was throttled to 200 ms inside Milkdown (now ~1 frame, patched at build time in
  `apps/web/vite.config.ts`, which fails loudly if a Milkdown upgrade changes it) and both were
  animated with `transition: all 0.2s` (now position changes are instant).
- Tables, restyled after Obsidian: row/column grips are a quiet six-dot handle outside the table
  (no longer a boxed “=” over the text), a selected row/column/cell block gets one rounded accent
  outline with a light tint (text stays crisp), and the delete/align toolbar opens in the gutter or
  above the table instead of covering neighbouring rows. Dragging shows an outlined ghost row/column.
- Tables work like Obsidian's: Enter moves to the cell below (and adds a new row on the last row),
  Shift+Enter inserts a line break inside the cell. Cell breaks are saved as `<br />` and read back
  as real breaks. Mod+Enter still leaves the table.
- Duplicate a document (sidebar ⋯ menu): a full copy, screenshots and edits included, named “… copy”.
- Bookmarks: ⋯ → Bookmark… puts a document in a group (or at the top level). The sidebar gets a
  Files / Bookmarks switch; Bookmarks is a collapsible tree of groups (create, rename, delete — deleting
  a group keeps its bookmarks). Bookmarked files show a marker in the Files list.
- Reading view keeps task checkboxes live, like Obsidian: text is read-only, but ticking a `- [ ]` item edits and autosaves the document.
- Rename documents: sidebar menu → Rename, double-click the name (sidebar or title bar), or F2. The name
  is stored separately from the markdown (never edits your text, no save conflicts), shows in the tab
  title and the PDF file name, and a blank name goes back to the first heading.
- Obsidian-style views: **Live Preview** (the line with the caret shows its markdown syntax, faintly)
  and **Reading view** (read-only, book/pencil toggle, ⌘⇧E).
- Fixed: the custom-colour swatch in the screenshot editor now dims and ignores clicks when the
  current tool has no colour, like the other swatches.
- Fixed: the same screenshot pasted or duplicated more than once in a document shared one image, so
  annotating one changed all of them. Duplicates are now separated into independent copies (also
  repairs existing documents when opened).
- Redesigned keyboard shortcuts dialog: one keycap per key in platform order, typed markdown shown
  separately from key chords, search, context hints, and the screenshot-editor section first when
  opened from the annotator. Tooltips share the same registry (`apps/web/src/app/shortcuts.ts`).
- Shortcuts dialog opens with ⌘/ (Ctrl+/) from anywhere, including while typing; `?` still works.
- Version history is now ⌘⇧H (was ⌘⌥⇧H).
- Fixed the advertised table shortcut: type `|3x2|` then Space.

## 0.1.0 — 2026-12-13
- Single-surface markdown editor (Milkdown Crepe) with byte-preserving round trips.
- Screenshot blocks: paste / drop / pick upload, in-place annotator (shapes, arrows, text, steps,
  pixelate/blur/blackout redaction, crop), non-destructive revisions.
- Async PDF export: supervised worker process, durable leased queue, deterministic output,
  Typst-style keep-with-next, tall screenshots fit one page, export tray.
- Durability: IndexedDB drafts, debounced CAS saves, offline retry, crash recovery, multi-tab
  coordination.
- Version history: auto + named versions covering images, preview with diff, restore with undo,
  make a copy.
- Test suites (unit, API, PDF lint, concurrency) and a load test.
