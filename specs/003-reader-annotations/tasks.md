<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Reader Navigation and Annotations

- **Feature:** `003-reader-annotations`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Reader Navigation and Annotations
- **Deliverable:** Tasks: Reader Navigation and Annotations
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 38h

### U01 (T001) — 1h [standard]
- [x] T001 Serve the reader page at `GET /read/{key}` and answer 404 for a key with no stored PDF in `server/src/app.rs` and `server/src/reader.rs`
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 Serve the PDF with an `ETag` of its bytes and accept a reader save only with a matching `If-Match` that keeps the item's provenance in `server/src/app.rs` and `server/src/library.rs`
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 [US1] Give every stored paper the reader address `<origin>/read/{key}` and return it from a capture, per FR-001 and US1/AC1, in `server/src/reader.rs` and `server/src/app.rs`
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 [US1] Write the page shown into the reader URL fragment on each page change, per FR-002, in `src/web/reader/main.tsx`
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 [US1] Open the page named by `#page=N` on reload, before the recorded reading position, per US1/AC3 and SC-005, in `src/web/reader/main.tsx` and `src/web/reader/viewer.ts`
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 [US1] Show the open failure over the viewer and keep the library record, per US1/AC2 and FR-007, in `src/web/reader/Reader.tsx`
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 [US1] Report a page outside the PDF, or a malformed page fragment, per FR-007, SC-004 and the edge case "A page may be outside the document's valid page range", in `src/web/reader/viewer.ts` and `src/web/reader/main.tsx`
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 [US1] Record the page read and reopen the paper there when the address names no page, per Constitution III, in `src/web/reader/documentStorage.ts` and `server/src/library.rs`
  - Acceptance: see spec.md and plan.md

### U09 (T009) — 1h [standard]
- [x] T009 [US2] Go to a page typed into the page box, per FR-003 and US2/AC1, in `src/web/reader/viewer.ts` (page controls moved into the toolbar)
  - Acceptance: see spec.md and plan.md

### U10 (T010) — 1h [standard]
- [x] T010 [US2] Move to an outline entry's location, per FR-004 and US2/AC2, through EmbedPDF's sidebar ordered by `outlineFirst` in `src/web/reader/viewer.ts`
  - Acceptance: see spec.md and plan.md

### U11 (T011) — 1h [standard]
- [x] T011 [US2] Open search with Ctrl+F, focus its field, and step through results with Enter and Shift+Enter, per FR-004 and US2/AC2, in `src/web/reader/viewer.ts`
  - Acceptance: see spec.md and plan.md

### U12 (T012) — 1h [standard]
- [x] T012 [US2] Open a PDF with no outline and no text layer, and show an empty outline and a search with no results without an error, per FR-004 and the edge case "A document may have no outline or searchable text", in `tests/library-e2e.test.ts` with a fixture in `tests/fixtures/`
  - Acceptance: see spec.md and plan.md

### U13 (T013) — 1h [standard]
- [x] T013 [US3] Highlight selected text from the right-click menu, per FR-005 and US3/AC1, in `src/web/reader/pointerInput.ts`
  - Acceptance: see spec.md and plan.md

### U14 (T014) — 1h [standard]
- [x] T014 [US3] Highlight with the toolbar tool and the pen, and keep the highlight in the stored PDF after the paper is closed and reopened, per FR-005, FR-006 and US3/AC1, in `src/web/reader/pointerInput.ts` and `src/web/reader/documentStorage.ts`
  - Acceptance: see spec.md and plan.md

### U15 (T015) — 1h [standard]
- [x] T015 [US3] Write a text note and find it at its location after a reload, per FR-005, FR-006, US3/AC2 and SC-002, through EmbedPDF's free-text tool and `src/web/reader/documentStorage.ts`
  - Acceptance: see spec.md and plan.md

### U16 (T016) — 1h [standard]
- [x] T016 [US3] Edit the text of an existing note and find the edited text after a reload, per FR-005, in `tests/library-e2e.test.ts`
  - Acceptance: see spec.md and plan.md

### U17 (T017) — 1h [standard]
- [x] T017 [US3] Remove a selected highlight with Delete or Backspace, and with the pen eraser, and keep the removal in the stored PDF, per FR-005, in `src/web/reader/pointerInput.ts`
  - Acceptance: see spec.md and plan.md

### U18 (T018) — 1h [standard]
- [x] T018 [US3] Remove a text note and keep the removal in the stored PDF after a reload, per FR-005, in `tests/library-e2e.test.ts`
  - Acceptance: see spec.md and plan.md

### U19 (T019) — 1h [standard]
- [x] T019 [US3] Show a failed save without claiming success, keep the user's copy, and ask before leaving, per FR-007, SC-004 and the edge case "Annotation persistence may fail", in `src/web/reader/documentStorage.ts` and `src/web/reader/documents.ts`
  - Acceptance: see spec.md and plan.md

### U20 (T020) — 1h [standard]
- [x] T020 [US3] Show a save refused because the PDF changed elsewhere, and let the user save their copy over it, per FR-007, in `src/web/reader/Reader.tsx` and `src/web/reader/documentStorage.ts`
  - Acceptance: see spec.md and plan.md

### U21 (T021) — 1h [standard]
- [x] T021 [US3] Select the highlight tool with one press and leave no tool options popup open over the page, per FR-005 and COMPLAINTS.md, in `src/web/reader/viewer.ts`
  - Acceptance: see spec.md and plan.md

### U22 (T022) — 1h [standard]
- [x] T022 [US3] Let keys reach the reader without a click first, in Chromium, per FR-005 and COMPLAINTS.md, in `src/web/reader/documents.ts` and `src/web/reader/viewer.ts`
  - Acceptance: see spec.md and plan.md

### U23 (T023) — 1h [standard]
- [x] T023 [US3] Let keys reach the reader without a click first, in the desktop WebKitGTK app, per FR-005 and COMPLAINTS.md, in `tests/desktop_workflow.py`
  - Acceptance: see spec.md and plan.md

### U24 (T024) — 1h [standard]
- [x] T024 Expose `citation_title`, `citation_author` and `citation_pdf_url` on the reader page, and update `citation_title` when the title changes, per FR-008, in `server/templates/reader.html` and `src/web/reader/main.tsx`
  - Acceptance: see spec.md and plan.md

### U25 (T025) — 1h [standard]
- [x] T025 Keep provenance and mirrors out of the reader and the reader full width, per FR-009, in `src/web/reader/Reader.tsx`
  - Acceptance: see spec.md and plan.md

### U26 (T026) — 1h [standard]
- [x] T026 Record the time from opening a reader URL with a page to that page shown, per SC-001, in `tests/library-e2e.test.ts`
  - Acceptance: see spec.md and plan.md

### U27 (T027) — 1h [standard]
- [x] T027 Report a page outside the PDF and a malformed `#page=` fragment in the reader: in `laidOut` in `src/web/reader/viewer.ts`, when the start page exceeds `totalPages`, show a status message through `storage.show` that names the page and the page count, open page 1 and record page 1 (the code now records the out-of-range page at `viewer.ts:398`); in `src/web/reader/main.tsx`, pass a fragment that fails `HASH_PAGE` to the same message. Prove it first with a failing test in `tests/library-e2e.test.ts` that opens `/read/reading#page=99` and `#page=abc` and asserts the message and page 1. Per FR-007, SC-004 and the edge case "A page may be outside the document's valid page range" (missing).
  - Acceptance: see spec.md and plan.md

### U28 (T028) — 1h [standard]
- [x] T028 Add a reload test in `tests/library-e2e.test.ts` that records a reading position on one page (as `tests/library-e2e.test.ts:2215` does), then opens `/read/reading#page=7` and asserts page 7 is shown and the fragment still reads `#page=7`, so the fragment is proven to win over the recorded position. Per US1/AC3 and SC-005 (partial).
  - Acceptance: see spec.md and plan.md

### U29 (T029) — 1h [standard]
- [x] T029 Add a test in `tests/library-e2e.test.ts` that makes a stored PDF unreadable (overwrite its bytes under `bucket.root`), opens its reader, and asserts "The PDF could not be opened" (`src/web/reader/Reader.tsx:264`) and that the item's library row stays. Per US1/AC2 and FR-007 (partial).
  - Acceptance: see spec.md and plan.md

### U30 (T030) — 1h [standard]
- [x] T030 Add a fixture PDF without an outline or a text layer to `tests/fixtures/`, and a test in `tests/library-e2e.test.ts` that opens it, opens the outline tab and searches a word, and asserts an empty outline, no search result, and no error. Per FR-004 and the edge case "A document may have no outline or searchable text" (partial).
  - Acceptance: see spec.md and plan.md

### U31 (T031) — 1h [standard]
- [x] T031 Make one press on the highlight tool button of EmbedPDF's annotation toolbar select the highlighter and leave no tool options popup open, through EmbedPDF's UI schema or a command registered in `viewerConfig` in `src/web/reader/viewer.ts` (no new toolbar component, AGENTS.md invariant 7). Prove it first with a failing test in `tests/desktop_workflow.py` that presses the button and asserts `getActiveTool()?.id` is the highlighter and no popup is open. Per FR-005 and COMPLAINTS.md (missing).
  - Acceptance: see spec.md and plan.md

### U32 (T032) — 1h [standard]
- [x] T032 Add a test in `tests/desktop_workflow.py` that opens a PDF from the library and, before any click in the reader, sends PageDown and Ctrl+= and asserts the scroll and zoom change in the release WebKitGTK app; fix `src/web/reader/documents.ts` or `src/web/reader/viewer.ts` if it fails. Per FR-005 and COMPLAINTS.md (partial).
  - Acceptance: see spec.md and plan.md

### U33 (T033) — 1h [standard]
- [x] T033 Add a test in `tests/library-e2e.test.ts` that writes a note with `writeNote`, reopens the PDF, edits the note's text in EmbedPDF's free-text editor, reloads, and asserts the edited text in `notesOnFirstPage` and not the old text. Per FR-005 and the US3 independent test (partial).
  - Acceptance: see spec.md and plan.md

### U34 (T034) — 1h [standard]
- [x] T034 Add a test in `tests/library-e2e.test.ts` that writes a note, reloads, selects the note, presses Delete in Annotate mode, reloads, and asserts the note is gone from `notesOnFirstPage`. Per FR-005 and the US3 independent test (partial).
  - Acceptance: see spec.md and plan.md

### U35 (T035) — 1h [standard]
- [x] T035 Add an assertion in `tests/library-e2e.test.ts` that the reader at `/read/{key}` shows no provenance or mirror details and that the viewer fills the reader's width. Per FR-009 (partial).
  - Acceptance: see spec.md and plan.md

### U36 (T036) — 1h [standard]
- [x] T036 Record the time from `page.goto` of `/read/{key}#page=N` to page N shown in `tests/library-e2e.test.ts`, write it to the test's durable timing log, and fail above 5 s. Per SC-001 (missing).
  - Acceptance: see spec.md and plan.md

### U37 (T037) — 1h [standard]
- [x] T037 Add a test in `tests/library-e2e.test.ts` that writes a note and at once navigates away from the reader page, and asserts the leave prompt and then the saved note, per FR-005 and FR-007.
  - Acceptance: see spec.md and plan.md

### U38 (T038) — 1h [standard]
- [x] T038 Make a reader address with a page open at that page with no jump to page 1 on the way, for a PDF whose reading record has a fitted zoom, per FR-002 and FR-003. The red test `tests/library-e2e.test.ts:2717` fails with the reader's page changes [7, 1, 7] where [7] is expected (2026-11-25). On the provisioned app the same race once ended on page 1, with `#page=1` in the address. Ruled out: running the restore of `restoreOnceSized` (`src/web/reader/positions.ts`) a microtask after the zoom gate opens; the test still saw [7, 1, 7]. Cause, from a probe of the viewport's scrollTop and scrollHeight at each page change: the zoom that opens the gate queues a scroll to the top, which lands in the next animation frame after the restore's instant `scrollToPage` has already ended its page change, so EmbedPDF reports page 1. Fix: the restore asks the viewport for an instant scroll to the page's place, queued after the zoom's scroll, in place of `scrollToPage`, whose page change names the page before the viewport moves (`specs/008-reader-workspace-architecture/contracts/viewer.md`). A first fix with `scrollToPage` at behavior `auto` left the page change of a back walk open on WebKitGTK (CI run 45654074799, `test_a_reading_session`). The red test passes with the page changes [7], and `test_a_reading_session` passes (2026-11-26).
  - Acceptance: see spec.md and plan.md
