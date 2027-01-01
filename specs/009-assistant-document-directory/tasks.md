<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Assistant Document Directory

- **Feature:** `009-assistant-document-directory`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Assistant Document Directory
- **Deliverable:** Tasks: Assistant Document Directory
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 31h

### U01 (T001) — 1h [standard]
- [x] T001 Complete the bounded-context model, lifecycle rules and zero-escape-hatch
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 Record the storage, OpenCode move, discovery and verification decisions in
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 Add failing real-HTTP proofs for capture layout, extraction placement and
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 Implement `<root>/<key>/` paths and resumable non-overwriting legacy migration in
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 Route every remaining production reader and writer, including Zotero attachment
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 [US1] Verify the session location and preservation of the session ID on move in `tests/server-ai.test.ts`.
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 [US1] Verify a real shell read of a paper artifact through the live provider in `tests/server-ai-live.ts`.
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 [US1] Grant the reader shell access and direct it to its working directory in `server/src/ai.rs`.
  - Acceptance: see spec.md and plan.md

### U09 (T009) — 1h [standard]
- [x] T009 [US1] Supply the exact displayed page and optional correlation hint and retire
  - Acceptance: see spec.md and plan.md

### U10 (T010) — 1h [standard]
- [x] T010 [US2] Add a failing same-session regression for an unregistered artifact added
  - Acceptance: see spec.md and plan.md

### U11 (T011) — 1h [standard]
- [x] T011 [US2] Remove extraction-driven workspace and `reader-view` refreshes while
  - Acceptance: see spec.md and plan.md

### U12 (T012) — 1h [standard]
- [x] T012 [P] Align the amended constitution and current behavior contracts in
  - Acceptance: see spec.md and plan.md

### U13 (T013) — 1h [standard]
- [x] T013 Record the document-directory decision in the `PLAN-PDF-BUCKET-ROADMAP` card's
  - Acceptance: see spec.md and plan.md

### U14 (T014) — 1h [standard]
- [x] T014 Run the focused real-HTTP, Rust and TypeScript checks, execute
  - Acceptance: see spec.md and plan.md

### U15 (T015) — 1h [standard]
- [x] T015 [US2] CRITICAL: Preserve the last complete extraction across replacement failures in `server/src/store.rs`. Exercise a failure during publication through the extraction path and verify that the previous Markdown and its matching artifacts remain available after restart per Constitution IV and FR-008 (contradicts).
  - Acceptance: see spec.md and plan.md

### U16 (T016) — 1h [standard]
- [x] T016 Preserve other papers' directories when moving legacy artifacts in `server/src/layout.rs`. Cover a legacy `notes.pdf` beside a current `notes.md/` paper, and the corresponding PDF and extraction suffix collisions. Preserve both identities and their contents, or stop before moving an ambiguous entry and report the conflict per FR-009 and FR-010 (contradicts).
  - Acceptance: see spec.md and plan.md

### U17 (T017) — 1h [standard]
- [x] T017 [US1] Bind chat reuse in `server/src/ai.rs` to paper identity across deletion and recapture. Open a chat, delete the paper, capture a different PDF under the same key, and verify it gets a fresh conversation while a location move for the original paper retains its conversation per US1/AC3 (partial).
  - Acceptance: see spec.md and plan.md

### U18 (T018) — 1h [standard]
- [x] T018 [US2] Verify the identity of the extraction input when publishing in `server/src/extractions.rs` and `server/src/store.rs`. Exercise a plugin that finishes after its paper is deleted and the key reused. Report the stale result and preserve the replacement paper and its artifacts per FR-001 and FR-006 (partial).
  - Acceptance: see spec.md and plan.md

### U19 (T019) — 1h [standard]
- [x] T019 [US2] CRITICAL: Define the publication commit point in `server/src/extraction_publication.rs`. Exercise a failure retiring the journal after both new paths are installed. Verify the HTTP outcome and the visible Markdown and artifacts agree immediately and after restart per Constitution IV, FR-008 and T015 (contradicts).
  - Acceptance: see spec.md and plan.md

### U20 (T020) — 1h [standard]
- [x] T020 Use a no-overwrite filesystem operation for legacy moves in `server/src/layout.rs`. Treat existing directory entries, including dangling symlinks, as collisions. Verify a conflict preserves both the source file and the destination entry per FR-010 and T004 (partial).
  - Acceptance: see spec.md and plan.md

### U21 (T021) — 1h [standard]
- [x] T021 [US1] Handle a legacy chat mapping left by a key reused before upgrade in `server/src/ai.rs`. Verify identity before reusing a conversation or sending a page update. Exercise first open and first page update for an ambiguous mapping, and preserve the existing chat when continuity can be established per US1/AC3 and T017 (partial).
  - Acceptance: see spec.md and plan.md

### U22 (T022) — 1h [standard]
- [x] T022 Make deletion and key reuse safe while extraction journal cleanup is pending in `server/src/store.rs` and `server/src/extraction_publication.rs`. Extend the retirement-failure HTTP regression: restore write access, delete the paper before stopping the server, then restart and verify the library opens with the paper absent. Also verify that cleanup cannot change a replacement paper's artifacts when it reuses the key. Trace to FR-009, SC-005 and T019 (partial).
  - Acceptance: see spec.md and plan.md

### U23 (T023) — 1h [standard]
- [x] T023 [P] [US2] Extend `tests/server-ai-live.ts`: open the PDF-only chat, invoke an eligible extraction through the app’s extraction action, wait for publication, and ask the same session for a passage unique to the output. Compare the answer and observed file read with the published passage without supplying its path. Keep the existing unknown-file discovery case. If this exposes a failure, commit the failing case before correcting its owner in `server/src/extractions.rs` or `server/src/ai.rs`.
  - Acceptance: see spec.md and plan.md

### U24 (T024) — 1h [standard]
- [x] T024 [P] [US3] In `tests/server-ai.test.ts`, exercise the public replacement, session-open and reader page-report actions with distinguishable editions, using the arXiv fixtures in `tests/server-sources.test.ts`. Verify that a failed download preserves the captured session and subsequent page delivery. After success at the same key, navigate before opening a new chat and verify the old transcript receives no update. Open the fresh session, navigate again, and check both transcripts. Repeat replacement with the same arXiv version and verify the new session ID persists. If a branch fails, commit its failing regression before correcting the edition check at session open or page delivery in `server/src/ai.rs`.
  - Acceptance: see spec.md and plan.md

### U25 (T025) — 1h [standard]
- [x] T025 After T023 and T024 and any resulting fixes, provision the final revision and execute the installed-reader scenarios in `specs/009-assistant-document-directory/quickstart.md` on port 8770. Verify a same-chat answer from an app-produced extraction and an arXiv-only answer after replacement. Compare sessions and page updates across failure, success and repeat selection.
  - Acceptance: see spec.md and plan.md

### U26 (T026) — 1h [standard]
- [x] T026 Exercise session open and page delivery overlapping same-key arXiv replacement in `tests/server-ai.test.ts`. Pause after the captured edition is selected, commit replacement, then resume the request. Compare both session IDs and reader-view entries with distinguishable PDF passages. Coordinate edition selection, page-content reads and delivery in `server/src/ai.rs` with the replacement commit in `server/src/arxiv.rs` so an old conversation cannot receive the new edition’s context per FR-013 and SC-006 (partial).
  - Acceptance: see spec.md and plan.md

### U27 (T027) — 1h [standard]
- [x] T027 Finish the two outstanding T025 answer checks on the final installed revision using `specs/009-assistant-document-directory/quickstart.md`. Compare the fresh chat’s answer with a passage unique to the replacement PDF. In the open chat, run extraction from the app, verify a completed shell read of the published Markdown and compare the quotation with the file. Complete T025 when both checks pass per US3/AC1, US2/AC1 and SC-004 (partial).
  - Acceptance: see spec.md and plan.md

### U28 (T028) — 1h [standard]
- [x] T028 Bind page reports from `src/web/reader/documentStorage.ts` to the edition displayed when the page changed. In `server/src/library.rs`, verify the edition when committing the reading position and carry that identity through assistant delivery. Exercise a delayed report from the captured PDF arriving after replacement and after the new chat opens. Verify that the stored reading position and both chats remain unchanged, then that a report from the replacement reader succeeds. Cover failed and repeat promotion, where the edition stays current, per FR-013 and SC-006 (partial).
  - Acceptance: see spec.md and plan.md

### U29 (T029) — 1h [standard]
- [x] T029 Verify the T025/T027 installed answers on the revision containing T028. Compare the replacement chat’s answer with the replacement PDF and the existing extraction chat’s quotation with the published Markdown and its completed shell read. Use scheduled results only if they exercised that revision, per US2/AC1, US3/AC1 and SC-004 (partial).
  - Acceptance: see spec.md and plan.md

### U30 (T030) — 1h [standard]
- [x] T030 CRITICAL: Keep the last complete extraction readable from an open assistant session until publication makes the complete successor visible. In `server/src/extraction_publication.rs`, the current sequence retires both old paths and then installs the new artifact directory before the new Markdown. Use the existing publication pause in `tests/server-extractions.test.ts` to exercise direct reads from the paper directory during a rerun. Verify that the old result remains readable before the commit point, the complete new result is visible after success, and failure retains the complete old result, per Constitution IV, FR-008 and US2/AC2 (contradicts).
  - Acceptance: see spec.md and plan.md

### U31 (T031) — 1h [standard]
- [x] T031 Verify source grounding on port 8770 after arXiv replacement. Ask the fresh chat for a body passage absent from the captured PDF and verify both the observed read of the replacement PDF and the answer against that passage, per Constitution IV, US3/AC1 and T029 (partial).
  - Acceptance: see spec.md and plan.md
