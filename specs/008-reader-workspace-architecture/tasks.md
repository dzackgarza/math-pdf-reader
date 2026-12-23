# Tasks: Reader Workspace Architecture

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md),
[data-model.md](data-model.md), [contracts/reader-control.md](contracts/reader-control.md)

**Tests**: Constitution Development Workflow: a failing focused test before each
behaviour change. A task is `[X]` only when the source and a test that exercises the
behaviour through its real path are both named below it.

## Phase 1: Foundational (the per-window manager)

- [X] T001 Hold every awake PDF in one EmbedPDF viewer per window, with the built-in tab
  bar off, in `src/web/reader/Reader.tsx` and `src/web/reader/viewer.ts`, per FR-001
  - Evidence: `src/web/reader/Reader.tsx:253` (one `PDFViewer`), `src/web/reader/viewer.ts:258` (`tabBar: "never"`), `:277`; `src/web/reader/documents.ts:142-146` (`openDocumentBuffer`). Test `tests/library-e2e.test.ts:1413` (`readerKeys()` at `:1484` reads the one manager's document order).
- [X] T002 Route opening, activation and closing through the document manager in
  `src/web/reader/documents.ts`, per FR-002 (open, activate, close)
  - Evidence: `src/web/reader/documents.ts:142-146`, `:187-193`, `:335`. Test `tests/library-e2e.test.ts:1352` (open, Ctrl+Tab, Ctrl+W, close button at `:1395-1410`).
- [X] T003 Keep the Library tab first and available while reader tabs are open in
  `src/web/tabs.tsx`, per FR-004
  - Evidence: `src/web/tabs.tsx:30`, `:68`, `:308-322`. Test `tests/library-e2e.test.ts:1352` (Library keeps its selection; Ctrl+Tab reaches the Library row at `:1398`).

## Phase 2: User Story 1 - Work with multiple papers (P1)

- [X] T004 [US1] Add an end-to-end test in `tests/library-e2e.test.ts` that opens two
  awake PDFs at distinct pages and zooms, switches between them, and checks each page and
  zoom, per US1/AC1, US1/AC2, FR-005, SC-001
  - Evidence: test `tests/library-e2e.test.ts:1439` (opens `notes` at page 3 and 150% and `reading` at page 5 and 80%, switches notes, reading, Library, notes, reading; `showsPage` and `zoomOf` after each switch; each switch timed from the tab click to `showsPage`, logged as `reader switch timing`, and fails above 2 s). Source: the reader host (`src/web/reader/documents.ts` `activate`) and EmbedPDF's per-document scroll and zoom state. Run 2026-11-25, pass; switches 107 to 607 ms.
- [X] T005 [US1] Sleep the tab shown longest ago past five awake tabs and wake it at its
  page, place and zoom in `src/web/reader/documents.ts` and `src/web/reader/positions.ts`,
  per US1/AC3, FR-005, FR-009 (reactivation)
  - Evidence: `src/web/reader/documents.ts:35`, `:304-318`; `src/web/reader/positions.ts:51`, `:87`. Test `tests/library-e2e.test.ts:1413` (`:1483-1492`: closed in the manager, zoom and scroll restored); run 2026-11-25, pass.
- [X] T006 [US1] Offer Sleep Tab in the tab menu in `src/web/tabs.tsx`, per FR-005
  - Evidence: `src/web/tabs.tsx:152-155`, `:227-228`. Test `tests/library-e2e.test.ts:1413` (`:1505`).
- [X] T007 [US1] Time each switch in the T004 test and fail above 2 s, per SC-005
  - Evidence: test `tests/library-e2e.test.ts:1439` (opens `notes` at page 3 and 150% and `reading` at page 5 and 80%, switches notes, reading, Library, notes, reading; `showsPage` and `zoomOf` after each switch; each switch timed from the tab click to `showsPage`, logged as `reader switch timing`, and fails above 2 s). Source: the reader host (`src/web/reader/documents.ts` `activate`) and EmbedPDF's per-document scroll and zoom state. Run 2026-11-25, pass; switches 107 to 607 ms.

## Phase 3: User Story 2 - One coherent reader (P2)

- [X] T008 [US2] Check in the T004 test that a Library round trip keeps each reader's
  page and zoom, per US2/AC1 and the edge case "a library view may be visible while a
  reader remains loaded"
  - Evidence: test `tests/library-e2e.test.ts:1439` (opens `notes` at page 3 and 150% and `reading` at page 5 and 80%, switches notes, reading, Library, notes, reading; `showsPage` and `zoomOf` after each switch; each switch timed from the tab click to `showsPage`, logged as `reader switch timing`, and fails above 2 s). Source: the reader host (`src/web/reader/documents.ts` `activate`) and EmbedPDF's per-document scroll and zoom state. Run 2026-11-25, pass; switches 107 to 607 ms.
- [X] T010 [US2] Add an end-to-end test that activates a PDF from the library and from
  its tab and checks that the selected tab, the shown PDF and its page agree, per US2/AC2, SC-002
  - Evidence: test `tests/library-e2e.test.ts:1475` (from a library row and from a tab: exactly one active tab, the viewer's active document and the shown page agree after each step; the library rows then show `4 / 10` and `6 / 10`). Source: `src/web/tabs.tsx` `show`, `src/web/reader/documents.ts` `activate`. Run 2026-11-25, pass.
- [X] T011 [US2] Settle the save before a reader closes and keep the reading record
  apart from the reader, per US2/AC3, FR-008 and the edge case "closing a reader must not
  delete the paper or its reading record"
  - Evidence: `src/web/reader/documents.ts:335`; `src/web/reader/documentStorage.ts:213`, `:266-282`. Tests `tests/library-e2e.test.ts:1519` (close saves the note first), `:2215` (record shown in the library after the reader is left, `:2228-2234`).
- [X] T012 [US2] Write `#page=N` into the standalone reader address and open at it, per
  FR-006 (standalone page)
  - Evidence: `src/web/reader/main.tsx:38-49`. Test `tests/library-e2e.test.ts:1110` (`:1163-1170`).
- [X] T013 [US2] Make the library window address follow the shown reader and its page in
  `src/web/tabs.tsx`, per FR-006 (tab mode)
  - Evidence: `src/web/windowAddress.ts` (`showReaderAddress`, `showLibraryAddress`, `useLibraryLocation`), `src/web/tabs.tsx` (`onPage` passed to `Reader`; the `shown` effect), `src/web/main.tsx` (router hook). Test `tests/library-e2e.test.ts:1516`: red on the unfixed code (expected `/read/notes#page=1`, received `/#/unfiled`), green after; `:2450` (Timeline) now checks `/read/reading` while the tab shows and `/#/timeline` after the Library tab. Run 2026-11-25.

## Phase 4: User Story 3 - Persist reader work (P3)

- [X] T015 [US3] Save the exported PDF bytes with `If-Match` and keep exactly the
  accepted bytes, per US3/AC1, FR-007, SC-003
  - Evidence: `src/web/reader/documentStorage.ts:154`; `server/src/library.rs:243` (412 on a stale tag). Tests `tests/library-api.test.ts:664` (`:700-704`), `tests/library-e2e.test.ts:2011`.
- [X] T016 [US3] Report a 412 save conflict and never overwrite silently, per US3/AC2,
  FR-007, SC-004 and the edge case "a stale save must not overwrite newer bytes"
  - Evidence: `src/web/reader/documentStorage.ts:171`, `:256`; `src/web/reader/Reader.tsx:222-245`. Tests `tests/library-api.test.ts:715-718`, `tests/library-e2e.test.ts:1579` (`:1607`, `:1625`), `:1689` (`:1723`); `:1579` run 2026-11-25, pass.
- [X] T017 [US3] Restore the saved document and last viewed page at reload of
  `/read/<key>`, per US3/AC3, FR-009 (standalone reload)
  - Evidence: `src/web/reader/viewer.ts:59`, `:376`. Tests `tests/library-e2e.test.ts:2011` (note after reload), `:2215` (`:2245` reopens at page 4).
- [X] T018 [US3] Record the last viewed page per item without a filing change, per FR-008
  - Evidence: `src/web/reader/documentStorage.ts:266-282`; `server/src/library.rs:268-297`. Tests `tests/library-api.test.ts:742`, `tests/library-e2e.test.ts:2215`.

## Outside automated tasks

- SC-005 names users, but its measure is acceptance-test runs; T007 builds it. No success
  criterion here needs a human study.

## Dependencies

- T008 and T007 extend T004.

## Phase 5: Convergence

- [X] T019 Add an end-to-end test in `tests/library-e2e.test.ts` that opens two awake PDFs, sets page 3 at 150% in one and page 5 at 80% in the other, switches A, B, Library, A, B, and checks each page and zoom with `showsPage` and `zoomOf`, per US1/AC1, US1/AC2, US2/AC1, FR-005, SC-001 (partial). The code relies on EmbedPDF per-document state; no test switches between two awake PDFs.
  - Evidence: test `tests/library-e2e.test.ts:1439` (opens `notes` at page 3 and 150% and `reading` at page 5 and 80%, switches notes, reading, Library, notes, reading; `showsPage` and `zoomOf` after each switch; each switch timed from the tab click to `showsPage`, logged as `reader switch timing`, and fails above 2 s). Source: the reader host (`src/web/reader/documents.ts` `activate`) and EmbedPDF's per-document scroll and zoom state. Run 2026-11-25, pass; switches 107 to 607 ms.
- [X] T021 Add an end-to-end test in `tests/library-e2e.test.ts` that opens a PDF from the library row, then shows a second by its tab, and checks that the selected tab, the shown PDF and its page agree after each step, per US2/AC2, SC-002 (missing).
  - Evidence: test `tests/library-e2e.test.ts:1475` (from a library row and from a tab: exactly one active tab, the viewer's active document and the shown page agree after each step; the library rows then show `4 / 10` and `6 / 10`). Source: `src/web/tabs.tsx` `show`, `src/web/reader/documents.ts` `activate`. Run 2026-11-25, pass.
- [X] T022 Pass `onPage` from `src/web/tabs.tsx` to `Reader` and write the shown reader's address and page into the library window with `history.replaceState`, restoring the library route when the Library tab is shown, with a test in `tests/library-e2e.test.ts`, per FR-006 (partial).
  - Evidence: `src/web/windowAddress.ts` (`showReaderAddress`, `showLibraryAddress`, `useLibraryLocation`), `src/web/tabs.tsx` (`onPage` passed to `Reader`; the `shown` effect), `src/web/main.tsx` (router hook). Test `tests/library-e2e.test.ts:1516`: red on the unfixed code (expected `/read/notes#page=1`, received `/#/unfiled`), green after; `:2450` (Timeline) now checks `/read/reading` while the tab shows and `/#/timeline` after the Library tab. Run 2026-11-25.
- [X] T024 Add `zoom` to `ReadingSchema` and `ReadingRequestSchema` in `src/contract/library.ts:138-156`, store it in `server/src/library.rs` `reading`, send it from `src/web/reader/documentStorage.ts:266-282`, and open at it in `src/web/reader/viewer.ts:59`, with an API test in `tests/library-api.test.ts` and a reload test in `tests/library-e2e.test.ts`, per FR-008, FR-009, US3/AC3 and the Key Entity Reading Record "page, zoom" (partial).
  - Evidence: `ZoomLevelSchema` in `src/contract/library.ts` (required in `ReadingRequestSchema`, optional in the stored `ReadingSchema`, because records the user already holds have no zoom); `server/src/library.rs` `reading` stores it; `DocumentStorage.zoomChanged` and `scheduleRecord` record a page or zoom change; `viewer.ts` `laidOut` opens at the recorded zoom and the `onZoomChange` subscription. Tests: `tests/library-api.test.ts` "the reader's last viewed page and zoom are recorded" (red: 400 for a report with zoom; green after) and `tests/library-e2e.test.ts` "the reader records a change of zoom" (red: last report had no zoom; green after: reopens at page 4 and 150 %, and a PDF opened and left sends no report). Run 2026-11-25.
- [X] T025 Record the library window's open tab keys, their order and the shown tab, and reopen them after a window reload in `src/web/tabs.tsx` and `src/web/reader/documents.ts`, with a reload test in `tests/library-e2e.test.ts`, per FR-009 and US3/AC3 (missing). A reload of the library window now shows no reader tabs.
  - Evidence: `WindowTabsSchema` and `WINDOW_TABS_KEY` in `src/contract/library.ts`; `src/web/windowTabs.ts`; `ReaderControl.saved` and `restore` (`src/web/reader/documents.ts`); `src/web/tabs.tsx` keeps the tabs at `pagehide` and restores them after a reload; `src/web/reader/main.tsx` hands a reloaded tab address back to the library page. Test `tests/library-e2e.test.ts` "a reload of the library window gives back its tabs": red on the unfixed code (expected tabs `["notes", "reading"]`, received `[]`); the first run after the fix failed on the address (`/read/reading` before the reader reported its page), so the window now names the restored tab's saved page at once and the test waits for the address; green after. Run 2026-11-25.
- [X] T027 Send a page or zoom change that waits for its 1 s pause when the window leaves (`pagehide`), in `src/web/reader/documentStorage.ts` and `src/web/reader/documents.ts`, with a test in `tests/library-e2e.test.ts`, per FR-008 and FR-009 (missing). A page change made under 1 s before a reload or a navigation is lost: the library shows the old page, and the next open starts there.
  - Evidence: `DocumentStorage.leaving` sends a waiting record at once with `keepalive`; `src/web/reader/documents.ts` calls it for every open PDF at `pagehide`. Test `tests/library-e2e.test.ts` "a page change made just before the window leaves is recorded": red on the unfixed code (expected 7, received null), green after. Run 2026-11-25.
- [X] T026 Time each switch in the T019 test from the tab selection to `showsPage` and fail above 2 s, writing the times to the test log, per SC-005 (missing).
  - Evidence: test `tests/library-e2e.test.ts:1439` (opens `notes` at page 3 and 150% and `reading` at page 5 and 80%, switches notes, reading, Library, notes, reading; `showsPage` and `zoomOf` after each switch; each switch timed from the tab click to `showsPage`, logged as `reader switch timing`, and fails above 2 s). Source: the reader host (`src/web/reader/documents.ts` `activate`) and EmbedPDF's per-document scroll and zoom state. Run 2026-11-25, pass; switches 107 to 607 ms.

## Phase 6: One record for each reader tab (issue #66)

- [X] T028 Reproduce MPR-066-LOAD-IDENTITY-01 in `tests/library-e2e.test.ts` with two regressions, per issue #66
  - Evidence: commit 8338eca. Both fail on the unfixed reader at the alert assertion ("The PDF could not be opened: Failed to fetch").
- [X] T029 Model the tab machine in `ReaderTabs.tla` with its configurations, and add `just check-reader-tabs` to `justfile`, `test-ci`, `README.md` and `specs/000-feedback-loop/spec.md`, per plan.md "Give each reader tab one record and one owner"
  - Evidence: each configuration ends with the exit code that `test-ci` states.
- [X] T030 Replace the maps `held`, `titles`, `bookmarks`, `recent`, `laidOut` and `parked` by one ordered list of tab records in `src/web/reader/`, with the stale-opening repair, and add the scenarios of the plan's acceptance to `tests/library-e2e.test.ts`, per issue #66 (depends on T028, T029)
  - Evidence: `PaperTab` and `ReaderHost.tabs` in `src/web/reader/readerHost.ts`; `openLoaded`, `leave`, `placeKept` and `useDocuments` in `src/web/reader/documents.ts`; `followOrder` in `src/web/reader/viewer.ts`. The two regressions of T028 pass. Six scenarios in `tests/library-e2e.test.ts` cover sleeping tabs that are not neighbours, a tab moved in the viewer, a tab closed while its PDF loads, a tab closed while the viewer loads its PDF, a title that arrives while tabs sleep and load, and a reload while a sleeping tab's PDF loads. The last one failed first: the reload aborted the fetch, the tab failed before `pagehide`, and its place was lost.
- [X] T031 Clear the findings that the reader-tab change adds to CI's complexity and Semgrep checks (`leave` over the complexity bound, three `?? null` defaults, one `console.error` in `closeDocument`) in `src/web/reader/` and `tests/library-e2e.test.ts`, with no change of behaviour except that a failed close is an unhandled rejection (depends on T030)
  - Evidence: `shownAfter`, `documentHeld` and `releaseDocument` in `src/web/reader/documents.ts`. Lizard reports no function of `documents.ts` or `positions.ts` over complexity 8, and Semgrep with CI's rules reports none of the five expressions. Twelve reader scenarios of `tests/library-e2e.test.ts` pass, among them the two regressions of T028.
