<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Reader Workspace Architecture

- **Feature:** `008-reader-workspace-architecture`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Reader Workspace Architecture
- **Deliverable:** Tasks: Reader Workspace Architecture
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 27h

### U01 (T001) — 1h [standard]
- [x] T001 Hold every awake PDF in one EmbedPDF viewer per window, with the built-in tab
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 Route opening, activation and closing through the document manager in
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 Keep the Library tab first and available while reader tabs are open in
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 [US1] Add an end-to-end test in `tests/library-e2e.test.ts` that opens two
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 [US1] Sleep the tab shown longest ago past five awake tabs and wake it at its
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 [US1] Offer Sleep Tab in the tab menu in `src/web/tabs.tsx`, per FR-005
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 [US1] Time each switch in the T004 test and fail above 2 s, per SC-005
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 [US2] Check in the T004 test that a Library round trip keeps each reader's
  - Acceptance: see spec.md and plan.md

### U09 (T010) — 1h [standard]
- [x] T010 [US2] Add an end-to-end test that activates a PDF from the library and from
  - Acceptance: see spec.md and plan.md

### U10 (T011) — 1h [standard]
- [x] T011 [US2] Settle the save before a reader closes and keep the reading record
  - Acceptance: see spec.md and plan.md

### U11 (T012) — 1h [standard]
- [x] T012 [US2] Write `#page=N` into the standalone reader address and open at it, per
  - Acceptance: see spec.md and plan.md

### U12 (T013) — 1h [standard]
- [x] T013 [US2] Make the library window address follow the shown reader and its page in
  - Acceptance: see spec.md and plan.md

### U13 (T015) — 1h [standard]
- [x] T015 [US3] Save the exported PDF bytes with `If-Match` and keep exactly the
  - Acceptance: see spec.md and plan.md

### U14 (T016) — 1h [standard]
- [x] T016 [US3] Report a 412 save conflict and never overwrite silently, per US3/AC2,
  - Acceptance: see spec.md and plan.md

### U15 (T017) — 1h [standard]
- [x] T017 [US3] Restore the saved document and last viewed page at reload of
  - Acceptance: see spec.md and plan.md

### U16 (T018) — 1h [standard]
- [x] T018 [US3] Record the last viewed page per item without a filing change, per FR-008
  - Acceptance: see spec.md and plan.md

### U17 (T019) — 1h [standard]
- [x] T019 Add an end-to-end test in `tests/library-e2e.test.ts` that opens two awake PDFs, sets page 3 at 150% in one and page 5 at 80% in the other, switches A, B, Library, A, B, and checks each page and zoom with `showsPage` and `zoomOf`, per US1/AC1, US1/AC2, US2/AC1, FR-005, SC-001 (partial). The code relies on EmbedPDF per-document state; no test switches between two awake PDFs.
  - Acceptance: see spec.md and plan.md

### U18 (T021) — 1h [standard]
- [x] T021 Add an end-to-end test in `tests/library-e2e.test.ts` that opens a PDF from the library row, then shows a second by its tab, and checks that the selected tab, the shown PDF and its page agree after each step, per US2/AC2, SC-002 (missing).
  - Acceptance: see spec.md and plan.md

### U19 (T022) — 1h [standard]
- [x] T022 Pass `onPage` from `src/web/tabs.tsx` to `Reader` and write the shown reader's address and page into the library window with `history.replaceState`, restoring the library route when the Library tab is shown, with a test in `tests/library-e2e.test.ts`, per FR-006 (partial).
  - Acceptance: see spec.md and plan.md

### U20 (T024) — 1h [standard]
- [x] T024 Add `zoom` to `ReadingSchema` and `ReadingRequestSchema` in `src/contract/library.ts:138-156`, store it in `server/src/library.rs` `reading`, send it from `src/web/reader/documentStorage.ts:266-282`, and open at it in `src/web/reader/viewer.ts:59`, with an API test in `tests/library-api.test.ts` and a reload test in `tests/library-e2e.test.ts`, per FR-008, FR-009, US3/AC3 and the Key Entity Reading Record "page, zoom" (partial).
  - Acceptance: see spec.md and plan.md

### U21 (T025) — 1h [standard]
- [x] T025 Record the library window's open tab keys, their order and the shown tab, and reopen them after a window reload in `src/web/tabs.tsx` and `src/web/reader/documents.ts`, with a reload test in `tests/library-e2e.test.ts`, per FR-009 and US3/AC3 (missing). A reload of the library window now shows no reader tabs.
  - Acceptance: see spec.md and plan.md

### U22 (T027) — 1h [standard]
- [x] T027 Send a page or zoom change that waits for its 1 s pause when the window leaves (`pagehide`), in `src/web/reader/documentStorage.ts` and `src/web/reader/documents.ts`, with a test in `tests/library-e2e.test.ts`, per FR-008 and FR-009 (missing). A page change made under 1 s before a reload or a navigation is lost: the library shows the old page, and the next open starts there.
  - Acceptance: see spec.md and plan.md

### U23 (T026) — 1h [standard]
- [x] T026 Time each switch in the T019 test from the tab selection to `showsPage` and fail above 2 s, writing the times to the test log, per SC-005 (missing).
  - Acceptance: see spec.md and plan.md

### U24 (T028) — 1h [standard]
- [x] T028 Reproduce MPR-066-LOAD-IDENTITY-01 in `tests/library-e2e.test.ts` with two regressions, per issue #66
  - Acceptance: see spec.md and plan.md

### U25 (T029) — 1h [standard]
- [x] T029 Model the tab machine in `ReaderTabs.tla` with its configurations, and add `just check-reader-tabs` to `justfile`, `test-ci`, `README.md` and `specs/000-feedback-loop/spec.md`, per plan.md "Give each reader tab one record and one owner"
  - Acceptance: see spec.md and plan.md

### U26 (T030) — 1h [standard]
- [x] T030 Replace the maps `held`, `titles`, `bookmarks`, `recent`, `laidOut` and `parked` by one ordered list of tab records in `src/web/reader/`, with the stale-opening repair, and add the scenarios of the plan's acceptance to `tests/library-e2e.test.ts`, per issue #66 (depends on T028, T029)
  - Acceptance: see spec.md and plan.md

### U27 (T031) — 1h [standard]
- [x] T031 Clear the findings that the reader-tab change adds to CI's complexity and Semgrep checks (`leave` over the complexity bound, three `?? null` defaults, one `console.error` in `closeDocument`) in `src/web/reader/` and `tests/library-e2e.test.ts`, with no change of behaviour except that a failed close is an unhandled rejection (depends on T030)
  - Acceptance: see spec.md and plan.md
