# Tasks: assistant page context

## Implementation

The [assistant document directory task list](../009-assistant-document-directory/tasks.md)
owns this work. T007 verifies a real shell read, T008 changes the reader permissions,
T009 implements page hints, and T014 verifies the provisioned application.

| Task of 009 | Requirements and criteria |
| --- | --- |
| T007 | FR-002, FR-004, SC-001 |
| T008 | FR-002, FR-012, FR-013, FR-014, SC-004 |
| T009 | FR-003, FR-005, FR-007, FR-009, SC-002, SC-005 |
| T014 | FR-001, FR-008, SC-003, SC-006 |

## Page-anchored extractions (revision 2026-12-05)

- [x] T100 [US4] Commit the recorded two-page excerpt `tests/fixtures/mineru-cross-page/`
  (`content_list.json`, `layout.json`, `full.md`: PDF pages 14–15 of arXiv
  math/0007048v1 from a MinerU precise 3.4.4 run, `page_idx` renumbered to 0 and 1)
  and record its provenance in `tests/fixtures/README.md`.
- [x] T101 [US4] Red tests in `tests/test_mineru_precise.py` for User Story 4,
  scenarios 1 to 6.
- [x] T102 [US2] Red tests in `tests/server-ai.test.ts` for User Story 2, scenarios 3
  and 4, and for the FR-019 sentences in the reader agent's instructions.
- [x] T103 [US4] Render the page-anchored Markdown in
  `src/pdfbucket_extractors/mineru_precise.py` (FR-015, FR-016, FR-018).
- [x] T104 [US2] Page locator and session instructions in `server/src/ai.rs`
  (FR-005, FR-017, FR-019).
- [x] T105 Name the new cases in `quickstart.md`.

## Exact pages, complete pages and images (revision 2026-12-23)

- [x] T106 [US2] [US4] Red tests: a paper line in the form of an anchor in
  `tests/server-ai.test.ts`, `tests/test_mineru_precise.py` and
  `tests/test_mistral_ocr.py` (FR-017, FR-020); a result that lacks a page or a content
  block (FR-021); image files and references (FR-022). The stand-in APIs return one
  result page for each submitted page.
- [x] T107 [US4] Page index writer in `src/pdfbucket_extractors/pages.py`, used by
  `mineru_precise.py` and `mistral_ocr.py` (FR-020).
- [x] T108 [US2] Page locator from the page index and the session instruction in
  `server/src/ai.rs` (FR-005, FR-017, FR-019).
- [x] T109 [US4] Page coverage in `mineru_precise.py` and `mistral_ocr.py` (FR-021).
- [x] T110 [US4] Image files in `mineru_precise.py` and `mistral_ocr.py` (FR-022).

Order: T106 before T107 to T110; T107 before T108.

Order: T100 before T101; T101 before T103; T102 before T104. Each red test is
committed before its implementation.

## The life of the assistant process (revision 2026-12-24)

- [x] T111 [US3] Red test in `tests/server-ai.test.ts` for User Story 3, scenario 4,
  and a case for scenario 5 (FR-023).
- [x] T112 [US3] Create the assistant process from a thread that the app keeps, in
  `server/src/ai.rs` (FR-023).

Order: T111 before T112.
