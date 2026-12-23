# Implementation Plan: Reader Workspace Architecture

> Tier: implementation-adjacent
> Parent plan: `PLAN-PDF-BUCKET-ROADMAP` under `FEATURE-PDF-BUCKET`
> Externalized fit: existing roadmap issue tree; no new issue or PR is claimed.

**Branch**: `008-reader-workspace-architecture` (Spec Kit identifier; delivery stays on
`main`) | **Date**: 2026-11-25 | **Spec**: [spec.md](spec.md)

## Summary

One EmbedPDF viewer per window holds every awake PDF. Its DocumentManagerPlugin opens,
activates, orders and closes documents. The application adds four parts that EmbedPDF
2.15.1 does not supply: a tab row with a Library tab, sleep and wake of PDFs past five
awake tabs, back and forward navigation history, and shortcut scoping while the Library
is shown. Saves and reading records are application-owned and complete. The work that
remains is to make the tab row a projection of manager state only, to make the window
address follow the reader in tab mode, to restore tabs and zoom after a reload, and to
prove multi-paper page and zoom restore with an end-to-end test.

## Technical Context

**Language/Version**: TypeScript/Bun (web bundle and tests), Rust edition 2021 (server)

**Primary Dependencies**: `@embedpdf/react-pdf-viewer` 2.15.1 (npm latest) with its
DocumentManager, Commands, Scroll, Zoom and Annotation plugins; React; Radix Tabs and
ContextMenu; Axum

**Storage**: The PDF file in the item directory (annotation bytes); the filing document
(reading record: page, pages, viewedAt)

**Testing**: Puppeteer end-to-end tests over the built bundle and the real server
(`tests/library-e2e.test.ts`); real-HTTP API tests (`tests/library-api.test.ts`)

**Target Platform**: The user's Linux desktop app (Tauri window) and the loopback server

**Project Type**: Desktop application with a local web server

**Performance Goals**: SC-005: a switch between two open papers in under 2 s in 95% of
acceptance runs

**Constraints**: The application owns wiring only; EmbedPDF renders (constitution,
Architecture Constraint). Every reader page has a stable local URL. No second viewer
instance per window.

**Scale/Scope**: One window, up to five awake PDFs, any number of sleeping tabs

## Constitution Check

| Rule (Constitution 5.0.0) | Status |
| --- | --- |
| Application owns wiring only; EmbedPDF renders | Pass: one `PDFViewer`; no own renderer. The app-owned sleep, navigation history and tab row are wiring around features EmbedPDF 2.15.1 does not have. |
| Stable local URL for every PDF and reader page | Pass for `/read/<key>`. Partial in tab mode: the library window address does not follow the reader (FR-006). |
| Failing focused test first; provision before a user-visible change counts | Applies to every convergence task. |

No violation needs a Complexity Tracking entry.

## Project Structure

```text
specs/008-reader-workspace-architecture/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/reader-control.md
└── tasks.md

src/web/
├── tabs.tsx                 # Tab row, Library tab, open queue, close/sleep menu, tab keys
├── readerTabs.ts            # ReaderTabsApi the library uses to open and close readers
└── reader/
    ├── Reader.tsx           # One PDFViewer per window; projection(); scopeShortcuts; conflict bar
    ├── readerHost.ts        # ReaderControl, ReaderProjection, PaperTab, Opening, host state
    ├── documents.ts         # load, openDocumentBuffer, activate, sleep, wake, close, reload
    ├── documentStorage.ts   # Position, Positions (history), DocumentStorage (saves, reading)
    ├── positions.ts         # positionOf, placeOf, restore, restoreOnceSized
    ├── viewer.ts            # viewerConfig (tabBar "never"), connectViewer event wiring
    ├── commands.ts          # bucket:library, back, forward, night mode, copy link
    └── main.tsx             # Standalone /read/<key> page; #page=N in the address
server/src/library.rs        # PUT /api/items/<key>/reading
tests/
├── library-e2e.test.ts
└── library-api.test.ts
```

**Structure Decision**: Keep the current owners. `Reader.tsx` with `documents.ts` is the
per-window manager wrapper around EmbedPDF's DocumentManagerPlugin. `tabs.tsx` displays.
No new module is added.

## Current Architecture

- **One manager (FR-001).** `Reader.tsx:253` renders one `PDFViewer`. `viewer.ts:258`
  sets `tabBar: "never"` and `viewer.ts:277` starts with no documents. Every awake PDF is
  one document in the one DocumentManagerPlugin (`documents.ts:142-146`).
- **Tab row (FR-003, FR-004).** `tabs.tsx` draws `ReaderProjection` from
  `Reader.tsx`. The projection is the host's `tabs`, one record for each PDF tab in tab order
  (data-model.md, Workspace Tab). Its `active` is `host.focus`, the PDF asked for last, not
  `getActiveDocumentId()`. The Library tab is fixed first (`tabs.tsx:30`, `:68`).
- **Sleep (FR-005, FR-009).** Past `AWAKE_READERS = 5` (`documents.ts:35`) the tab shown
  longest ago settles its save and closes in the manager; its record keeps its
  `Position {pageNumber, x, y, zoom}`. Wake reopens it and
  `positions.ts` restores the place once the zoom gate opens. EmbedPDF 2.15.1 has no
  suspend.
- **Navigation history (FR-002).** `Positions` (`documentStorage.ts:70`) follows the
  PDF.js PDFHistory model. `viewer.ts:505` records a jump; `commands.ts:31`, `:79` step.
  EmbedPDF's history plugin is annotation undo, not navigation.
- **Shortcut scope.** EmbedPDF's shortcuts listen on `document`. `Reader.tsx:138-155`
  disables every shortcut category while the Library is shown. `tabs.tsx:204` adds
  capture-phase keys for tab stepping and close.
- **URL (FR-006).** The standalone page writes `#page=N` (`reader/main.tsx`). In the
  library window `tabs.tsx` passes `onPage` to `Reader`, and `windowAddress.ts` writes
  `/read/<key>#page=N` while a PDF's tab shows and the library route while the Library
  shows (contracts/reader-control.md, Window address).
- **Saves (FR-007).** `DocumentStorage` PUTs the exported bytes with `If-Match`
  (`documentStorage.ts:154`); a 412 sets the conflict (`:171`), which `Reader.tsx:222-245`
  shows with "Save my copy over it" and "Discard my copy".
- **Reading record (FR-008).** `documentStorage.ts:266-282` PUTs page, pages and edition
  to `/api/items/<key>/reading`. The record holds no zoom (`src/contract/library.ts:138`).
- **Reload (FR-009).** `/read/<key>` opens at the recorded page (`viewer.ts:59`). The
  library window restores no open tabs after a reload.

## Task Plan

### Prove multi-paper restore

- **Obligation**: US1/AC1, US1/AC2, US2/AC1, FR-005, SC-001.
- **Change**: An end-to-end test that opens two PDFs, sets a distinct page and zoom in
  each, switches between them and through the Library, and checks both.
- **Acceptance**: Each PDF shows its own page and zoom after every switch.
- **Commit boundary**: The test; a fix only if it fails.

### Prove that the tab row and the reader agree

- **Obligation**: US2/AC2, SC-002.
- **Change**: A test opens from the library and from a tab, and the selected tab, the
  shown PDF and its page agree.

### Make the address follow the reader

- **Obligation**: FR-006, FR-009.
- **Change**: Pass `onPage` in `tabs.tsx` and write `/read/<key>#page=N` (research.md).

### Restore tabs and zoom after reload

- **Obligation**: FR-008, FR-009, US3/AC3, Key Entity Reading Record (page, zoom).
- **Change**: Add zoom to the reading record; record the open tab set and reopen it.

### Give each reader tab one record and one owner

- **Obligation**: issue #66 with its comment MPR-066-LOAD-IDENTITY-01; FR-001, FR-003, FR-005, FR-009.
- **Reference**: the browsers' own tab record, one object with index, title, status and discarded
  flag ([Firefox](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/Tab),
  [Chrome](https://developer.chrome.com/docs/extensions/reference/api/tabs)).
- **Change**: `readerHost.ts` holds one ordered list of `PaperTab` records with one lifecycle state
  each; `documents.ts` implements the machine of [ReaderTabs.tla](ReaderTabs.tla); `Reader.tsx`,
  `viewer.ts`, `positions.ts` and `commands.ts` read the record. The maps `held`, `titles`,
  `bookmarks`, `recent`, `laidOut` and `parked` go. The session-storage format, `ReaderControl`,
  `ReaderProjection` and `DocumentStorage` stay.
- **Acceptance**: the two regressions of commit 8338eca pass; new browser scenarios for nonadjacent
  sleeping tabs woken in another order, a sleeping and a loading tab closed, a title that arrives
  while a tab sleeps or loads, overlapping loads, sleeps and closes, a reload, a reload while a
  sleeping tab wakes, and a document that EmbedPDF moves. They verify what the issue lists: no
  duplicate tab, no closed record that comes back, a stable logical order, the correct open
  documents and the saved positions, also after a restore. Each `just check-reader-tabs` configuration passes, and the existing reader scenarios of
  `tests/library-e2e.test.ts` pass unchanged.
- **Commit boundary**: the model with its recipe, then the record with its scenarios.

### Measure the switch time

- **Obligation**: SC-005.
- **Change**: Time each switch in the multi-paper test and record it.

## Risks / Recovery / Stop Rules

- An EmbedPDF upgrade can add suspend, view state or scoped shortcuts. At each upgrade,
  delete the app part that upstream replaces.

## Decision Log

- Decision: Plan against the installed EmbedPDF 2.15.1, not the online docs.
  Rationale: The online docs describe `layout.tabs`, a Stage view-state API and
  viewer-scoped shortcuts that the installed package lacks.
  Date/author: 2026-11-25, planning.

- Decision: The place of a tab is stable while it sleeps, wakes and loads.
  Rationale: Before, a waking tab stood after the awake tabs until its PDF opened, and a sleeping tab
  kept an old index when an earlier tab closed. Two PDFs that load together keep their order; before,
  the one that arrived first came first.
  Date/author: 2026-12-23, issue #66.
- Decision: Wait for EmbedPDF to finish with a PDF's earlier document before it opens that PDF again.
  Rationale: EmbedPDF 2.15.1 applies load and close results by document id. The model finds a tab
  without a document when the two overlap (`OpensWhileClosing.cfg`).
  Date/author: 2026-12-23, issue #66.

## Revision Notes

- 2026-11-25: Initial plan from the current source.
