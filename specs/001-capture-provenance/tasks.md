<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: PDF Capture and Provenance

- **Feature:** `001-capture-provenance`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: PDF Capture and Provenance
- **Deliverable:** Tasks: PDF Capture and Provenance
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 39h

### U01 (T001) — 1h [standard]
- [x] T001 [P] Add capture fixture metadata and expected outcomes to `tests/fixtures/README.md`
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 [P] Add shared capture-contract test helpers for multipart and download requests in `tests/capture-helpers.ts`
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 Confirm the focused capture commands and browser prerequisites in `specs/001-capture-provenance/quickstart.md`
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 [P] Add strict capture request, response, and open-reader event assertions in `src/contract/capture.ts`
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 [P] Define shared capture failure categories and actionable messages in `src/contract/capture.ts`
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 Add cross-browser eligibility fixtures for MIME type, `.pdf` path, disposition filename, POST, small frame, and bucket-origin cases in `tests/fixtures/capture-cases.ts`
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 [P] [US1] Add shared eligibility parity tests for Chrome and Firefox in `tests/capture-e2e.test.ts`
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 [P] [US1] Add capture failure and native-open assertions in `tests/capture-e2e.test.ts`
  - Acceptance: see spec.md and plan.md

### U09 (T009) — 1h [standard]
- [x] T009 [P] [US1] Add real desktop reader-open and Wayland focus timing coverage in `tests/desktop_workflow.py`
  - Acceptance: see spec.md and plan.md

### U10 (T010) — 1h [standard]
- [x] T010 [US1] Normalize the shared PDF response predicate for case-insensitive MIME, path, and disposition matching in `src/extension/interception.ts`
  - Acceptance: see spec.md and plan.md

### U11 (T011) — 1h [standard]
- [x] T011 [US1] Apply the shared GET, frame, and own-origin eligibility policy to Firefox response interception in `src/extension/firefox-interception.ts`
  - Acceptance: see spec.md and plan.md

### U12 (T012) — 1h [standard]
- [x] T012 [US1] Preserve Chrome download handoff paths and convert capture failures into the shared actionable outcome in `src/extension/entrypoints/background.ts`
  - Acceptance: see spec.md and plan.md

### U13 (T013) — 1h [standard]
- [x] T013 [US1] Stream Firefox PDF responses through the shared capture request and render the native-open failure action in `src/extension/entrypoints/capture/main.ts`
  - Acceptance: see spec.md and plan.md

### U14 (T014) — 1h [standard]
- [x] T014 [US1] Surface enabled, disabled, unreachable, and stale capture states consistently in `src/extension/bucket-status.ts` and `src/extension/entrypoints/popup/main.ts`
  - Acceptance: see spec.md and plan.md

### U15 (T015) — 1h [standard]
- [x] T015 [US1] Preserve the `open-reader` event's `reader_url` and `title` contract and keep capture success independent of desktop focus in `server/src/events.rs` and `server/src/app.rs`
  - Acceptance: see spec.md and plan.md

### U16 (T016) — 1h [standard]
- [x] T016 [US1] Catch reader-open focus errors, dispatch an actionable local focus-failure status, and render it without invalidating capture in `desktop/src-tauri/src/follow-open-events.js` and `src/web/Workspace.tsx`
  - Acceptance: see spec.md and plan.md

### U17 (T017) — 1h [standard]
- [x] T017 [P] [US2] Add capture-response and embedded-provenance integration tests for new and existing records in `tests/server-capture.test.ts`
  - Acceptance: see spec.md and plan.md

### U18 (T018) — 1h [standard]
- [x] T018 [P] [US2] Add reindex/readback assertions for URL, timestamp, and original hash in `tests/test_titles.py`
  - Acceptance: see spec.md and plan.md

### U19 (T019) — 1h [standard]
- [x] T019 [US2] Ensure staged capture bytes, captured timestamp, and original SHA-256 are embedded before durable storage in `server/src/store.rs`
  - Acceptance: see spec.md and plan.md

### U20 (T020) — 1h [standard]
- [x] T020 [US2] Preserve immutable provenance when a duplicate capture returns an existing record in `server/src/store.rs`
  - Acceptance: see spec.md and plan.md

### U21 (T021) — 1h [standard]
- [x] T021 [US2] Validate capture request fields and return explicit non-success responses without publishing `open-reader` in `server/src/app.rs`
  - Acceptance: see spec.md and plan.md

### U22 (T022) — 1h [standard]
- [x] T022 [US2] Ensure library reindexing derives the captured PDF identity from embedded provenance rather than a sidecar-only record in `src/pdfbucket/provenance.py` and `server/src/index.rs`
  - Acceptance: see spec.md and plan.md

### U23 (T023) — 1h [standard]
- [x] T023 [P] [US3] Add an attempt-order test proving the embedded original URL is tried once before mirrors in stored order in `tests/server-sources.test.ts`
  - Acceptance: see spec.md and plan.md

### U24 (T024) — 1h [standard]
- [x] T024 [P] [US3] Add mismatched-byte and unavailable-source tests proving the local record remains and recovery is unsuccessful in `tests/server-sources.test.ts`
  - Acceptance: see spec.md and plan.md

### U25 (T025) — 1h [standard]
- [x] T025 [P] [US3] Add verify-state tests for accessible, changed, and dead original/mirror locations in `tests/server-sources.test.ts`
  - Acceptance: see spec.md and plan.md

### U26 (T026) — 1h [standard]
- [x] T026 [US3] Make source verification record explicit accessible, changed, and dead outcomes with diagnostics in `server/src/sources.rs`
  - Acceptance: see spec.md and plan.md

### U27 (T027) — 1h [standard]
- [x] T027 [US3] Enforce original-before-mirror traversal and original SHA-256 matching during rebuild in `server/src/sources.rs`
  - Acceptance: see spec.md and plan.md

### U28 (T028) — 1h [standard]
- [x] T028 [US3] Preserve the missing-paper index record and return an explicit unrestored outcome when no source matches in `server/src/source_routes.rs`
  - Acceptance: see spec.md and plan.md

### U29 (T029) — 1h [standard]
- [x] T029 [US3] Keep Needs Re-fetch entries actionable and expose original URL, mirror count, and rebuild failure state in `src/web/components/MissingList.tsx`
  - Acceptance: see spec.md and plan.md

### U30 (T030) — 1h [standard]
- [x] T030 [P] Add contract coverage for `/capture-bytes`, `/capture-download`, `/api/import-url`, and `/api/events` in `tests/capture-contract.test.ts`
  - Acceptance: see spec.md and plan.md

### U31 (T031) — 1h [standard]
- [x] T031 [P] Add browser manifest checks for Chrome MV3 and Firefox interception permissions in `tests/extension-manifest.test.ts`
  - Acceptance: see spec.md and plan.md

### U32 (T032) — 1h [standard]
- [x] T032 Run the focused commands from `specs/001-capture-provenance/quickstart.md` and record any required fixture adjustments
  - Acceptance: see spec.md and plan.md

### U33 (T033) — 1h [standard]
- [x] T033 Run repository QC through `just test-commit` from `justfile` and resolve feature-caused failures without weakening assertions
  - Acceptance: see spec.md and plan.md

### U34 (T034) — 1h [standard]
- [x] T034 [P] Update `docs/m1.md` with the final capture eligibility, failure, focus, provenance, and recovery evidence
  - Acceptance: see spec.md and plan.md

### U35 (T035) — 1h [standard]
- [x] T035 Run `scripts/launch` against the installed build and verify capture, reader opening, focus status, and recovery behavior in the running app
  - Acceptance: see spec.md and plan.md

### U36 (T036) — 1h [standard]
- [x] T036 Define `tests/fixtures/recovery-cases.ts` and assert that at least 95% of fixtures with a matching original or mirror source are restored per SC-003
  - Acceptance: see spec.md and plan.md

### U37 (T037) — 1h [standard]
- [x] T037 Align Python support metadata with the Python 3.14 implementation boundary
  - Acceptance: see spec.md and plan.md

### U38 (T038) — 1h [standard]
- [x] T038 [US1] Report the focus failure when the desktop refuses the focus after a capture (FR-009, SC-006), visibly over the captured paper, in `desktop/src-tauri/src/follow-open-events.js` and `src/web/tabs.tsx`; the two focus cases of `tests/desktop_workflow.py` prove a refused and a granted focus
  - Acceptance: see spec.md and plan.md

### U39 (T039) — 1h [standard]
- [x] T039 Name the CI case of each manual browser check in `specs/001-capture-provenance/quickstart.md`; these cases replace the check of the installed build in T035
  - Acceptance: see spec.md and plan.md
