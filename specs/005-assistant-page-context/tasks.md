# Tasks: assistant page context

## Implementation

The [assistant document directory task list](../009-assistant-document-directory/tasks.md)
owns this work. T007 verifies a real shell read, T008 changes the reader permissions,
T009 implements page hints, and T014 verifies the provisioned application.

## Page-anchored extractions (revision 2026-12-05)

- [ ] T100 [US4] Commit the recorded two-page excerpt `tests/fixtures/mineru-cross-page/`
  (`content_list.json`, `layout.json`, `full.md`: PDF pages 14–15 of arXiv
  math/0007048v1 from a MinerU precise 3.4.4 run, `page_idx` renumbered to 0 and 1)
  and record its provenance in `tests/fixtures/README.md`.
- [ ] T101 [US4] Red tests in `tests/test_mineru_precise.py` for User Story 4,
  scenarios 1 to 6.
- [ ] T102 [US2] Red tests in `tests/server-ai.test.ts` for User Story 2, scenarios 3
  and 4, and for the FR-019 sentences in the reader agent's instructions.
- [ ] T103 [US4] Render the page-anchored Markdown in
  `src/pdfbucket_extractors/mineru_precise.py` (FR-015, FR-016, FR-018).
- [ ] T104 [US2] Page locator and session instructions in `server/src/ai.rs`
  (FR-005, FR-017, FR-019).
- [ ] T105 Name the new cases in `quickstart.md`.

Order: T100 before T101; T101 before T103; T102 before T104. Each red test is
committed before its implementation.
