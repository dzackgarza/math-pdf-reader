<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Deliberate Zotero Transfer (dzackgarza/math-pdf-reader#60)

- **Feature:** `006-zotero-transfer`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Deliberate Zotero Transfer
- **Deliverable:** Tasks: Deliberate Zotero Transfer
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 38h

### U01 (T001) — 1h [standard]
- [x] T001 Run the write API health check before every Zotero action and answer
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 Refuse a send from a page on another site or another host name, so only the
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 [US1] Prove that capture, reading, extraction, filing and Retrieve metadata make no
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 [US1] Send to Zotero finds or makes the Zotero item for the PDF URL, then attaches
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 [US1] Use the existing Zotero item for a work Zotero already holds. Keep one PDF:
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 [US1] File the item that Send to Zotero makes or finds in Zotero's selected
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 [US1] Send to Zotero and Extract attaches the paper's existing arXiv source archive or
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 [US1] Send to Zotero and Extract with no extraction sends the PDF first, then runs
  - Acceptance: see spec.md and plan.md

### U09 (T009) — 1h [standard]
- [x] T009 [US1] Send PDF Only stores the PDF as a standalone attachment and needs no
  - Acceptance: see spec.md and plan.md

### U10 (T010) — 1h [standard]
- [x] T010 [US1] Offer the three sends as explicit controls: the inspector button and its menu,
  - Acceptance: see spec.md and plan.md

### U11 (T011) — 1h [standard]
- [x] T011 [US2] With Zotero unavailable, a send answers `zotero_unavailable`, records no Zotero
  - Acceptance: see spec.md and plan.md

### U12 (T012) — 1h [standard]
- [x] T012 [US2] Show the failure reason in the inspector and keep the paper openable, in
  - Acceptance: see spec.md and plan.md

### U13 (T013) — 1h [standard]
- [x] T013 [US2] After each failed send (`zotero_unavailable`, `zotero_failed`, `already_sent`,
  - Acceptance: see spec.md and plan.md

### U14 (T014) — 1h [standard]
- [x] T014 [US2] Retry after a PDF attachment failure: use the recorded Zotero item, perform
  - Acceptance: see spec.md and plan.md

### U15 (T015) — 1h [standard]
- [x] T015 [US2] When every plugin in the chain fails, keep the PDF in Zotero, attach no
  - Acceptance: see spec.md and plan.md

### U16 (T016) — 1h [standard]
- [x] T016 [US2] When Zotero rejects an incomplete record (`422` from `import_from_url`), answer
  - Acceptance: see spec.md and plan.md

### U17 (T017) — 1h [standard]
- [x] T017 [US2] When the selected collection is unavailable, make the send's target explicit,
  - Acceptance: see spec.md and plan.md

### U18 (T018) — 1h [standard]
- [x] T018 [US3] Serve reader pages with `citation_title`, `citation_author` and
  - Acceptance: see spec.md and plan.md

### U19 (T019) — 1h [standard]
- [x] T019 Exercise the send scenarios through the automated cases mapped in [the quickstart](quickstart.md).
  - Acceptance: see spec.md and plan.md

### U20 (T020) — 1h [standard]
- [x] T020 Add a loopback stub of the Zotero write API for tier-1 tests in
  - Acceptance: see spec.md and plan.md

### U21 (T021) — 1h [standard]
- [x] T021 CRITICAL: Pass Zotero's selected collection to `import_from_url` in
  - Acceptance: see spec.md and plan.md

### U22 (T022) — 1h [standard]
- [x] T022 Add an implicit-write audit to `tests/server-send.test.ts` with the T020 stub.
  - Acceptance: see spec.md and plan.md

### U23 (T023) — 1h [standard]
- [x] T023 Add a partial-failure retry test to `tests/server-send.test.ts` with the T020 stub.
  - Acceptance: see spec.md and plan.md

### U24 (T024) — 1h [standard]
- [x] T024 Add an all-plugins-fail test for `/zotero/extracted` to `tests/server-send.test.ts`
  - Acceptance: see spec.md and plan.md

### U25 (T025) — 1h [standard]
- [x] T025 Extend the live test at `tests/server-send-live.ts:226` to read the item's children
  - Acceptance: see spec.md and plan.md

### U26 (T026) — 1h [standard]
- [x] T026 Add a test of Send to Zotero and Extract on a paper that already has Markdown, with
  - Acceptance: see spec.md and plan.md

### U27 (T027) — 1h [standard]
- [x] T027 Assert the local paper after each failure in the send tests in
  - Acceptance: see spec.md and plan.md

### U28 (T028) — 1h [standard]
- [x] T028 Add a test of Zotero's refusal of an unidentified source to
  - Acceptance: see spec.md and plan.md

### U29 (T029) — 1h [standard]
- [x] T029 Add a library UI test to `tests/library-e2e.test.ts`. Press **Send to Zotero** in
  - Acceptance: see spec.md and plan.md

### U30 (T030) — 1h [standard]
- [x] T030 Make the send's answer to an unavailable selected collection explicit in
  - Acceptance: see spec.md and plan.md

### U31 (T031) — 1h [standard]
- [x] T031 Name the send's target in its answer. `SendResponse` in
  - Acceptance: see spec.md and plan.md

### U32 (T032) — 1h [standard]
- [x] T032 Keep the inspector's Open and Send to Zotero buttons usable while a send's
  - Acceptance: see spec.md and plan.md

### U33 (T033) — 1h [standard]
- [x] T033 Name where the paper went in each send's message in the library UI: "in the
  - Acceptance: see spec.md and plan.md

### U34 (T034) — 1h [standard]
- [x] T034 Say "Already in Zotero from an earlier send" when a send finishes an earlier send,
  - Acceptance: see spec.md and plan.md

### U35 (T035) — 1h [standard]
- [x] T035 [US2] Preserve the local paper and standalone attachment key if collection lookup fails after attachment. Retry the collection read without sending another attachment, then apply Keep offline. Exercise the failed and recovered sends through the HTTP API per FR-006 and SC-003. The saved values are Citation Transfer `itemKey`, `steps` (with `pdf`) and `pendingCollectionKey` in `data-model.md`.
  - Acceptance: see spec.md and plan.md

### U01_2 (T037, T038) — 1h [standard]
Paths: `src/contract/library.ts`, `server/src/send.rs`, `tests/server-send.test.ts`, `specs/006-zotero-transfer/tasks.md`
- [x] T037 [US2] Finish a replacement whose trash Zotero refused, in `server/src/send.rs`. Save Citation Transfer `pendingReplacement` (`data-model.md`; `ZoteroRecordSchema` in `src/contract/library.ts`) after the attach and before the trash. A `pdf` step of a record that has it follows plan.md "Send to Zotero". Per US2/AC2, US2/AC4 and FR-006. The case "a send whose old Zotero PDF cannot be trashed keeps the paper, and the next send trashes only that PDF" of ae00541 passes unchanged.
  - Acceptance: see spec.md and plan.md
- [x] T038 [US2] Prove the rest of US2/AC4 through the HTTP API in `tests/server-send.test.ts`: highlights added to the paper between the two sends reach Zotero; the old Zotero PDF stays when it has more annotations; and a third PDF from another client is refused and stays, as is an item that held several PDFs before the first send (edge case "A citation may hold several PDFs").
  - Acceptance: see spec.md and plan.md

### U02_2 (T039, T040) — 1h [standard]
Paths: `tests/server-send.test.ts`, `tests/fixtures/plugins/extractor.sh`, `specs/006-zotero-transfer/tasks.md`
- [x] T039 [US2] In `tests/server-send.test.ts`, extend the case "Send PDF Only retains the paper until the target collection can be named": the paper is intact after the failed read, the record holds `itemKey`, the `pdf` step and `pendingCollectionKey` (Citation Transfer in `data-model.md`), and the recovered send answers `created: false` and `performed: []` and removes the paper. Add the case of a paper that Keep offline holds: it stays, `pendingCollectionKey` is gone, and Zotero has one attachment. Per FR-006, SC-003, T035 and `contracts/send-api.md`.
  - Acceptance: see spec.md and plan.md
- [x] T040 [US1] Prove US1/AC5 for the source archive (the Attachment table and Citation Transfer `steps` in `data-model.md`) in `tests/server-send.test.ts`, with a `source` mode in `tests/fixtures/plugins/extractor.sh`: a paper without an extraction, a source plugin that succeeds after the PDF is in Zotero, `source.eprint` with the same bytes on the same item, one PDF, and `source`, not `markdown`, in `performed` and in the saved `steps`. Per FR-003 and SC-002.
  - Acceptance: see spec.md and plan.md

### U01_3 (T041, T042) — 1h [standard]
Paths: `tests/server-send.test.ts`, `tests/zotero-stub.ts`, `tests/fixtures/plugins/extractor.sh`, `server/src/send.rs`, `server/src/zotero.rs`, `specs/006-zotero-transfer/`, `docs/m3.md`, `justfile`
- [x] T041 [US2] Add the failing cases for the rest of US2/AC6 and US2/AC7 to `tests/server-send.test.ts`: an extraction that arrives before Send PDF Only finishes, a refused trash of a standalone PDF (Citation Transfer `pendingReplacement` in `data-model.md`), and a highlight made while the plugins run. `tests/zotero-stub.ts` trashes a standalone attachment and answers `items?itemKey`; `tests/fixtures/plugins/extractor.sh` gets a mode that waits for the test and fails.
  - Acceptance: see spec.md and plan.md
- [x] T042 [US2] Compare the paper with Zotero's PDF directly before the paper leaves (`compare_pdf` in `server/src/send.rs`), per FR-008, US2/AC5 to AC7 and plan.md "Design". The cases of cf32dbe and T041 pass unchanged, and so do the other cases of the file. `ZoteroSend.cfg` passes and `ForgetsHighlights.cfg` fails, both in the CI gate.
  - Acceptance: see spec.md and plan.md
