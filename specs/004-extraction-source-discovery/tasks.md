<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Structured Extraction and Source Discovery (dzackgarza/math-pdf-reader#67)

- **Feature:** `004-extraction-source-discovery`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Structured Extraction and Source Discovery
- **Deliverable:** Tasks: Structured Extraction and Source Discovery
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 90h

### U01 (T001) — 1h [standard]
- [x] T001 [P] Add source-discovery API schemas and types to `src/contract/library.ts`
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 [P] Add source-lineage and authoritative-extraction fields to the shared contract in `src/contract/library.ts`
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 [P] Add source-discovery fixture metadata and real PDF/source fixtures under `tests/fixtures/`
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 Document the source-discovery API and promotion state transition in `specs/004-extraction-source-discovery/contracts/source-discovery-api.md`
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 Persist the captured provenance, discovered arXiv source, and promotion time as historical lineage in the replacement PDF under the existing key; retain filing and reading state in `server/src/store.rs` and `server/src/organization.rs`
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 Add generated Rust contract registrations in `server/src/contract.rs` for source candidates, promotion requests/responses, lineage, and authoritative extraction state
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 Add explicit authoritative/source-kind state to extraction records in `server/src/extractions.rs` and `src/contract/extraction.ts`
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 Use the PDF store and library API in `tests/server-sources.test.ts` to verify embedded provenance and one library item after replacement
  - Acceptance: see spec.md and plan.md

### U09 (T009) — 1h [standard]
- [x] T009 [P] Add invalid-input error cases and source-host validation helpers in `server/src/error.rs` and `server/src/arxiv.rs`
  - Acceptance: see spec.md and plan.md

### U10 (T009a) — 1h [standard]
- [x] T009a [P] Add test-only configurable Atom/PDF endpoints and deterministic arXiv-shaped fixtures while keeping production host validation strict in `server/src/arxiv.rs` and `tests/fixtures/`
  - Acceptance: see spec.md and plan.md

### U11 (T010) — 1h [standard]
- [x] T010 [P] [US1] Add contract tests for extraction eligibility and authoritative status in `tests/extraction.test.ts`
  - Acceptance: see spec.md and plan.md

### U12 (T011) — 1h [standard]
- [x] T011 [P] [US1] Add integration tests for provider failure, partial-output cleanup, and non-authoritative state in `tests/server-extractions.test.ts`
  - Acceptance: see spec.md and plan.md

### U13 (T012) — 1h [standard]
- [x] T012 [P] [US1] Add manifest contract tests rejecting generic full-document PDF text providers in `tests/manifests.test.ts`
  - Acceptance: see spec.md and plan.md

### U14 (T013) — 1h [standard]
- [x] T013 [P] [US1] Define provider input/output and source-eligibility fields in `plugins/manifests/extractions.json`
  - Acceptance: see spec.md and plan.md

### U15 (T014) — 1h [standard]
- [x] T014 [US1] Enforce manifest eligibility and reject ineligible providers before process launch in `server/src/extractions.rs`
  - Acceptance: see spec.md and plan.md

### U16 (T015) — 1h [standard]
- [x] T015 [US1] Expose only eligible providers and visible failure/authoritative state in `src/web/components/ExtractionRunner.tsx`
  - Acceptance: see spec.md and plan.md

### U17 (T016) — 1h [standard]
- [x] T016 [US1] Store successful provider artifacts with explicit authoritative/source-kind state and remove or quarantine invalid partial output in `server/src/store.rs`
  - Acceptance: see spec.md and plan.md

### U18 (T017) — 1h [standard]
- [x] T017 [US1] Verify extraction API responses and library payloads contain the authoritative state in `src/contract/extraction.ts` and `src/contract/library.ts`
  - Acceptance: see spec.md and plan.md

### U19 (T018) — 1h [standard]
- [x] T018 [P] [US2] Add scoring tests for exact metadata, near matches, incomplete metadata, and no-match candidates in `server/src/arxiv.rs`
  - Acceptance: see spec.md and plan.md

### U20 (T019) — 1h [standard]
- [x] T019 [P] [US2] Add API contract tests for ranked candidates, confidence scores and reasons, malformed candidates, selectable low-scoring candidates, and non-ArXiv URLs in `tests/server-sources.test.ts`
  - Acceptance: see spec.md and plan.md

### U21 (T020) — 1h [standard]
- [x] T020 [US2] Add an end-to-end promotion test using a real local source fixture that verifies same-key PDF replacement, old PDF and extraction retirement, historical lineage, filing and reading state, and arXiv eligibility in `tests/server-sources.test.ts`
  - Acceptance: see spec.md and plan.md

### U22 (T021) — 1h [standard]
- [x] T021 [US2] Add a failure-path integration test proving failed fetch, invalid PDF, or persistence failure leaves the original item usable and reports an explicit error in `tests/server-sources.test.ts`
  - Acceptance: see spec.md and plan.md

### U23 (T021a) — 1h [standard]
- [x] T021a [US2] Add idempotency and atomicity tests proving repeated promotion returns the current key and failed publication leaves the captured paper and its state intact
  - Acceptance: see spec.md and plan.md

### U24 (T022) — 1h [standard]
- [x] T022 [P] [US2] Implement deterministic arXiv candidate search, confidence ranking, and candidate contracts in `server/src/arxiv.rs`
  - Acceptance: see spec.md and plan.md

### U25 (T023) — 1h [standard]
- [x] T023 [US2] Implement server-side candidate validation and source fetch verification for `POST /api/items/{key}/arxiv/promote` in `server/src/arxiv.rs` and `server/src/imports.rs`
  - Acceptance: see spec.md and plan.md

### U26 (T024) — 1h [standard]
- [x] T024 [US2] Implement atomic same-key replacement in `server/src/store.rs` and `server/src/organization.rs`: stage the arXiv PDF with its own provenance and historical capture lineage, exchange the paper directory, retire the old PDF and extraction, and preserve the captured paper on failure
  - Acceptance: see spec.md and plan.md

### U27 (T025) — 1h [standard]
- [x] T025 [US2] Expose promotion response and lineage state through `server/src/app.rs`, `server/src/state.rs`, and `src/contract/library.ts`
  - Acceptance: see spec.md and plan.md

### U28 (T025a) — 1h [standard]
- [x] T025a [US2] Expose historical lineage on the one current paper and keep it selected under its existing key
  - Acceptance: see spec.md and plan.md

### U29 (T026) — 1h [standard]
- [x] T026 [US2] Add browser actions for candidate search and explicit promotion/replacement in `src/web/libraryActions.ts`
  - Acceptance: see spec.md and plan.md

### U30 (T027) — 1h [standard]
- [x] T027 [US2] Add candidate replacement controls, progress, failure, and success messaging in `src/web/components/InspectorPanel.tsx`
  - Acceptance: see spec.md and plan.md

### U31 (T028) — 1h [standard]
- [x] T028 [US2] Refresh library state and keep the same paper selected after successful replacement in `src/web/Workspace.tsx`
  - Acceptance: see spec.md and plan.md

### U32 (T028a) — 1h [standard]
- [x] T028a [US2] Make repeated promotion return/select the existing key without creating another paper
  - Acceptance: see spec.md and plan.md

### U33 (T028b) — 1h [standard]
- [x] T028b [US2] Add visible progress, completion, and failure timing assertions for the 10-second readiness criterion
  - Acceptance: see spec.md and plan.md

### U34 (T029) — 1h [standard]
- [x] T029 [P] [US3] Add a source-backed arXiv extraction integration test that checks the stored LaTeX artifact and authoritative marker in `tests/server-extractions.test.ts`
  - Acceptance: see spec.md and plan.md

### U35 (T030) — 1h [standard]
- [x] T030 [P] [US3] Add a true-OCR/document-structure fixture test for non-arXiv extraction in `tests/server-extractions.test.ts`
  - Acceptance: see spec.md and plan.md

### U36 (T031) — 1h [standard]
- [x] T031 [US3] Add malformed/missing-source tests proving no PDF-text substitution is stored or selected in `tests/server-extractions.test.ts`
  - Acceptance: see spec.md and plan.md

### U37 (T032) — 1h [standard]
- [x] T032 [P] [US3] Implement arXiv source retrieval, archive validation, and LaTeX artifact storage in the declared extraction command and `server/src/extractions.rs`
  - Acceptance: see spec.md and plan.md

### U38 (T033) — 1h [standard]
- [x] T033 [US3] Enforce promoted-source eligibility when selecting the arXiv LaTeX provider in `server/src/extractions.rs` and `src/web/components/ExtractionRunner.tsx`
  - Acceptance: see spec.md and plan.md

### U39 (T034) — 1h [standard]
- [x] T034 [US3] Configure non-arXiv OCR/document-structure providers and reject generic PDF text output in `plugins/manifests/extractions.json`
  - Acceptance: see spec.md and plan.md

### U40 (T035) — 1h [standard]
- [x] T035 [US3] Represent the downloaded archive and authored files as the arXiv extraction in `src/contract/extraction.ts`
  - Acceptance: see spec.md and plan.md

### U41 (T035a) — 1h [standard]
- [x] T035a [US3] Add archive-level tests for readable source archives, missing/malformed source, and byte preservation of the original source artifact
  - Acceptance: see spec.md and plan.md

### U42 (T036) — 1h [standard]
- [x] T036 [P] Update `specs/004-extraction-source-discovery/quickstart.md` with the final promotion and extraction commands
  - Acceptance: see spec.md and plan.md

### U43 (T037) — 1h [standard]
- [x] T037 [P] Add user-facing source/provenance and promotion wording to `README.md` and relevant UI copy
  - Acceptance: see spec.md and plan.md

### U44 (T038) — 1h [standard]
- [x] T038 Run `git diff --check` and the focused Bun/Rust tests from `specs/004-extraction-source-discovery/quickstart.md`
  - Acceptance: see spec.md and plan.md

### U45 (T039) — 1h [standard]
- [x] T039 Run `just test-commit` and the applicable Rust/QC recipes; record any repository-wide pre-existing failures without weakening this feature's checks
  - Acceptance: see spec.md and plan.md

### U46 (T040) — 1h [standard]
- [x] T040 Verify explicit replacement through the normal launcher; do not run manual provisioning
  - Acceptance: see spec.md and plan.md

### U47 (T041) — 1h [standard]
- [x] T041 Assert the 20-fixture discovery corpus meets the 95% known-match ranking criterion
  - Acceptance: see spec.md and plan.md

### U48 (T042) — 1h [standard]
- [x] T042 Add failure-injection tests proving a failed replacement leaves the captured PDF, extraction, filing, and reading state intact per FR-014 (partial)
  - Acceptance: see spec.md and plan.md

### U49 (T043) — 1h [standard]
- [x] T043 Add a UI-facing timing test proving extraction readiness or failure is visible within 10 seconds after completion per SC-004 (missing)
  - Acceptance: see spec.md and plan.md

### U50 (T044) — 1h [standard]
- [x] T044 Add a server extraction integration test that runs the arXiv provider against a deterministic source fixture and verifies the authoritative LaTeX artifact per FR-008 (missing)
  - Acceptance: see spec.md and plan.md

### U51 (T045) — 1h [standard]
- [x] T045 Add a server extraction fixture test for a true OCR or document-structure provider on a non-arXiv item per FR-009 (missing)
  - Acceptance: see spec.md and plan.md

### U52 (T046) — 1h [standard]
- [x] T046 Add server integration coverage proving malformed or missing arXiv source leaves no authoritative or PDF-text substitute result per FR-010 and T031 (partial)
  - Acceptance: see spec.md and plan.md

### U53 (T047) — 1h [standard]
- [x] T047 Preserve the downloaded e-print archive and its authored project files per FR-008.
  - Acceptance: see spec.md and plan.md

### U54 (T048) — 1h [standard]
- [x] T048 Verify same-key arXiv replacement through the normal launcher per T040 and the constitution Development Workflow (missing)
  - Acceptance: see spec.md and plan.md

### U55 (T049) — 1h [standard]
- [x] T049 Add the deterministic 20-paper discovery corpus and assert at least 95% known-match ranking per SC-002 and T041 (missing)
  - Acceptance: see spec.md and plan.md

### U56 (T050) — 1h [standard]
- [x] T050 Remove approximate page-to-extraction mapping from assistant context and expose only exact reader page context per Constitution III (contradicts)
  - Acceptance: see spec.md and plan.md

### U57 (T051) — 1h [standard]
- [x] T051 Complete atomic replacement failure coverage for source fetch, validation, staging, and directory exchange; prove the current paper remains intact on each failure per T042 and FR-014 (partial)
  - Acceptance: see spec.md and plan.md

### U58 (T052) — 1h [standard]
- [x] T052 Complete the UI extraction readiness/failure timing assertion within 10 seconds per T043, SC-004 (missing)
  - Acceptance: see spec.md and plan.md

### U59 (T053) — 1h [standard]
- [x] T053 Complete server-boundary arXiv extraction coverage with an authoritative source artifact per T044, FR-008 (missing)
  - Acceptance: see spec.md and plan.md

### U60 (T054) — 1h [standard]
- [x] T054 Complete server-boundary true OCR/document-structure fixture coverage for non-arXiv items per T045, FR-009 (missing)
  - Acceptance: see spec.md and plan.md

### U61 (T055) — 1h [standard]
- [x] T055 Complete malformed/missing-source integration coverage proving no authoritative PDF-text fallback per T046, FR-010 (partial)
  - Acceptance: see spec.md and plan.md

### U62 (T056) — 1h [standard]
- [x] T056 Complete preservation of the original downloaded e-print archive as the authoritative artifact per T047 and the plan Archive Contract (partial)
  - Acceptance: see spec.md and plan.md

### U63 (T057) — 1h [standard]
- [x] T057 Complete normal-launcher runtime verification of replacement per T048 and the constitution Development Workflow (missing)
  - Acceptance: see spec.md and plan.md

### U64 (T058) — 1h [standard]
- [x] T058 Complete the deterministic 20-paper corpus and 95% ranking assertion per T049, SC-002 (missing)
  - Acceptance: see spec.md and plan.md

### U65 (T059) — 1h [standard]
- [x] T059 CRITICAL: Remove approximate page-to-extraction mapping from assistant context and expose only exact page context per T050 and Constitution III (contradicts)
  - Acceptance: see spec.md and plan.md

### U66 (T060) — 1h [standard]
- [x] T060 Add the required `source_kind` and `authoritative` fields to the plugin fixture in `tests/extraction.test.ts` so the eligibility contract test passes per T010, FR-001, and SC-001 (partial)
  - Acceptance: see spec.md and plan.md

### U67 (T061) — 1h [standard]
- [x] T061 Guard `null` from `readIndexExport` in `tests/server-sources.test.ts` so `tsc` and `just test-commit` pass, then rerun the focused checks and `just test-commit` per T038, T039, and the constitution Development Workflow (partial)
  - Acceptance: see spec.md and plan.md

### U68 (T062) — 1h [standard]
- [x] T062 Verify ranked discovery, promotion under the same key, retained filing and reading state, and publication of the original arXiv source. See the [automated acceptance cases](quickstart.md).
  - Acceptance: see spec.md and plan.md

### U69 (T063) — 1h [standard]
- [x] T063 Notify the index exporter when an extraction is placed, so the export carries the extraction's `sourceKind` and `authoritative` instead of a stale record, proven by a test that fails before the fix and passes after per FR-008, FR-011, and the plan Archive Contract (missing; found by T062) See Authoritative Extraction in `data-model.md` for both fields.
  - Acceptance: see spec.md and plan.md

### U70 (T064) — 1h [standard]
- [x] T064 Preserve TeX input commands and file paths exactly as supplied.
  - Acceptance: see spec.md and plan.md

### U71 (T065) — 1h [standard]
- [x] T065 Report an extraction directory without `metadata.json` as an explicit unlabelled extraction state in `server/src/index.rs`, the library contract and `src/web/components/ExtractionRunner.tsx`, so the user re-runs the extraction. See Authoritative Extraction in `data-model.md` for source kind and authority.
  - Acceptance: see spec.md and plan.md

### U72 (T066) — 1h [standard]
- [x] T066 Delete the page-to-extraction mapping that T059 left with no caller: `Store::locate` and `ExtractionLines` in `server/src/store.rs`, `src/pdfbucket/locate.py`, the `locate` command in `src/pdfbucket/cli.py`, and `tests/test_locate.py`, per Constitution III and T059 (partial).
  - Acceptance: see spec.md and plan.md

### U73 (T067) — 1h [standard]
- [x] T067 Compare authors by normalized name (surname and initials, with case and diacritics folded) in `author_similarity` in `server/src/arxiv.rs`, so "J. Kollár" matches "János Kollár". The Source Candidate confidence and reasons fields in `data-model.md` describe the result.
  - Acceptance: see spec.md and plan.md

### U74 (T068) — 1h [standard]
- [x] T068 Query arXiv by title terms instead of the exact phrase `ti:"<title>"` in `search_candidates` in `server/src/arxiv.rs`, and rank the candidates locally, so a captured title that differs in TeX markup, punctuation or subtitle still returns candidates, per FR-004 and the edge case "unusual mathematical notation" (partial). The Source Candidate confidence and reasons fields in `data-model.md` describe the result.
  - Acceptance: see spec.md and plan.md

### U75 (T069) — 1h [standard]
- [x] T069 Make the SC-002 corpus test in `tests/server-sources.test.ts` use captured-style metadata (abbreviated, reordered or missing authors, TeX in titles, changed subtitles) and an Atom feed that also holds distractor entries. The test now searches with each paper's exact title and authors against a feed that holds only the 20 corpus entries. Per SC-002 (partial).
  - Acceptance: see spec.md and plan.md

### U76 (T070) — 1h [standard]
- [x] T070 Report an arXiv API refusal (HTTP 429 or 503, with its `Retry-After`) or an unreachable API as a distinct upstream error that names arXiv and when to retry, and keep requests to the arXiv API at least 3 seconds apart, in `server/src/arxiv.rs` and the discovery controls in `src/web/components/InspectorPanel.tsx`. A refusal now shows as an `internal` error that contains the query URL. Per FR-017 (missing).
  - Acceptance: see spec.md and plan.md

### U77 (T071) — 1h [standard]
- [x] T071 Replace `webkit2gtk-driver` with `webkitgtk-webdriver` in the `ci-setup` recipe in `justfile`. The CI image has no install candidate for the old package, so Push QC fails in setup and no QC gate runs. Per T039 and the constitution Development Workflow (partial).
  - Acceptance: see spec.md and plan.md

### U78 (T072) — 1h [standard]
- [x] T072 Show the promoted paper's arXiv URL and historical capture URL in `src/web/components/InspectorPanel.tsx` on the one current item, per FR-019, FR-007 and FR-013 (missing).
  - Acceptance: see spec.md and plan.md

### U79 (T073) — 1h [standard]
- [x] T073 Refuse discovery for a placeholder title with an explicit error that tells the user to set the title, in `search_candidates` in `server/src/arxiv.rs` and the discovery controls in `src/web/components/InspectorPanel.tsx`, per FR-018 (missing). The running library holds items titled "View PDF", "None" and bare file names.
  - Acceptance: see spec.md and plan.md

### U80 (T074) — 1h [standard]
- [x] T074 Score title agreement alone when the capture has neither authors nor an abstract, per FR-004 and FR-006. Exercise title-only ranking in `tests/server-sources.test.ts`. The Source Candidate confidence and reasons fields in `data-model.md` describe the result.
  - Acceptance: see spec.md and plan.md

### U81 (T075) — 1h [standard]
- [x] T075 [US4] Plan enrichment at capture per FR-020 and Constitution II: update `plan.md`, `data-model.md`, `contracts/source-discovery-api.md` and `quickstart.md` for the provider order, the job that capture starts, and the visible failure state.
  - Acceptance: see spec.md and plan.md

### U82 (T076) — 1h [standard]
- [x] T076 [US4] Add a capture test in `tests/server-extractions.test.ts` that captures an arXiv fixture paper and a non-arXiv fixture paper, promotes a fixture arXiv match, takes no further action, and finds the complete extraction of each in its paper directory; run it to observe the failure, per FR-020 and SC-007.
  - Acceptance: see spec.md and plan.md

### U83 (T077) — 1h [standard]
- [x] T077 [US4] Start enrichment from capture and from a successful promotion in the server so that T076 passes, with a failed enrichment visible on the item, per FR-020 and FR-003.
  - Acceptance: see spec.md and plan.md

### U84 (T080) — 1h [standard]
- [x] T080 [US2] Exercise discovery with more than five valid feed entries and return every match, per FR-006.
  - Acceptance: see spec.md and plan.md

### U85 (T079) — 1h [standard]
- [x] T079 [US3] Preserve unresolved references as written and keep the previous source when a subsequent request returns only a PDF. See Authoritative Extraction in `data-model.md` for the source artifact and the authored files.
  - Acceptance: see spec.md and plan.md

### U86 (T081) — 1h [standard]
- [x] T081 [US3] In `tests/test_mineru_precise.py`, make the expired-URL case expect one new batch in the same run, and add cases for a lost allocation answer, a refused token, and the images, page indexes and cached chunk of a two-chunk PDF. Run each to observe its state on the present client, per FR-022, FR-023, FR-024 and FR-025. See Submission Receipt in `data-model.md` for the batch ID and the upload URL.
  - Acceptance: see spec.md and plan.md

### U87 (T082) — 1h [standard]
- [x] T082 [US3] In the `dzackgarza/MinerU-Ecosystem` fork, make `create_upload_batch` and `upload_file` public in `sdk/python/src/mineru/client.py`, with `submit` built on them, per FR-021 and FR-022. Prove the request order there with a local HTTP server.
  - Acceptance: see spec.md and plan.md

### U88 (T083) — 1h [standard]
- [x] T083 [US3] Pin the fork commit in `pyproject.toml` and `uv.lock`, and replace the MinerU client in `src/pdfbucket_extractors/mineru_precise.py` with the SDK, per FR-021 to FR-025. Remove the statement that a submission is a paid job. Every case of `tests/test_mineru_precise.py` passes.
  - Acceptance: see spec.md and plan.md

### U89 (T084) — 1h [standard]
- [x] T084 [US3] State the SDK, the receipt and the published images in `docs/m4.md`.
  - Acceptance: see spec.md and plan.md

### U01_2 (T085, T086, T087, T088, T089, T090, T091, T092, T093) — 1h [standard]
Paths: `src/pdfbucket_extractors/arxiv_source.py`, `server/src/store.rs`, `server/src/titles.rs`, `server/src/app.rs`, `server/src/guesses.rs`, `server/src/library.rs`, `server/src/sources.rs`, `docs/m2.md`, `specs/004-extraction-source-discovery/`
- [x] T085 [US3] Refuse a malformed single-file source in `unpack` in `src/pdfbucket_extractors/arxiv_source.py`, with one sentence and exit code 1, and report a single PostScript file as confirmed absence, per FR-003 and FR-009. Every case of `tests/test_arxiv_source.py` passes, and so does the malformed-source case of `tests/server-extractions.test.ts`. See Authoritative Extraction in `data-model.md` for the source artifact and the authored files.
  - Acceptance: see spec.md and plan.md
- [x] T086 [US2] Give `Store::record_metadata` in `server/src/store.rs` the provenance for which the metadata was looked up and refuse a write for another edition, and publish no metadata event for a superseded automatic lookup in `server/src/app.rs`, per FR-013 and FR-026. The promotion and annotation cases of `tests/server-titles.test.ts` pass.
  - Acceptance: see spec.md and plan.md
- [x] T087 [US3] Add `src/pdfbucket_extractors/chunks.py`, and the range by mean page size and the unchanged single-range PDF to `pages.py`, per FR-027 to FR-031. Cover in `tests/test_chunks.py` the progress steps, the stop at the first failure, a new job in the same run, the refusal of an empty result, a named wait and its limit, a changed PDF, and the original bytes. See Stored Chunk Result in `data-model.md`.
  - Acceptance: see spec.md and plan.md
- [x] T088 [US3] Use it in `src/pdfbucket_extractors/mineru_precise.py`, per FR-022 to FR-031. Add to `tests/test_mineru_precise.py` the cases of a rate-limited batch creation, a batch that is still running at the time limit, an upload past its time limit, a batch creation that ends in a server error, and a failure text without a traceback. Every earlier case passes.
  - Acceptance: see spec.md and plan.md
- [x] T089 [US3] Use it in `src/pdfbucket_extractors/mistral_ocr.py`, per FR-027 to FR-030, SC-009. The cases of commit 28a94a9 pass. Add the cases of the stored answer, a named wait, equal output from new and stored chunks, and a failure text without the key or a signed URL to `tests/test_mistral_ocr.py`.
  - Acceptance: see spec.md and plan.md
- [x] T090 [US3] Add `src/pdfbucket_extractors/mineru_flash.py`, per FR-032, with `tests/test_mineru_flash.py` against a local service.
  - Acceptance: see spec.md and plan.md
- [x] T091 [US3] In `tests/server-extractions.test.ts`, run both long-document providers of the shipped commands through the server against local services: 210 pages with MinerU Precise and 1050 pages with Mistral OCR. Check the published Markdown, page index and artifacts, per FR-002, FR-024, FR-027 and SC-009.
  - Acceptance: see spec.md and plan.md
- [x] T092 [US3] State the shared extraction, the failure text and the Mistral behaviour in `docs/m4.md`, and the commands of this phase in `quickstart.md`.
  - Acceptance: see spec.md and plan.md
- [x] T093 [US3] Report the steps at the service from `src/pdfbucket_extractors/mineru_precise.py` and `src/pdfbucket_extractors/mistral_ocr.py` through the receiver in `src/pdfbucket_extractors/chunks.py`, per FR-031. First add a case to `tests/test_mineru_precise.py` and one to `tests/test_mistral_ocr.py` that compare all steps of one chunk and find no signed URL in them.
  - Acceptance: see spec.md and plan.md
