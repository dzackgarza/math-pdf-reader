<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Math PDF Reader Runtime Foundation

- **Feature:** `000-runtime-foundation`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Math PDF Reader Runtime Foundation
- **Deliverable:** Tasks: Math PDF Reader Runtime Foundation
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 19h

### U01 (T001) — 1h [standard]
- [x] T001 Drive the release app through its own window on headless Weston under
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 Bind the bucket's port in the app's own process before the window loads, in
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 Derive the PDF and reader addresses from the key alone and route them in
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 [US1] Open the window on the app's own page, then go to the bucket origin's
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 [US1] Open a captured PDF's reader in a tab of the window from the
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 [US1] Open a stored PDF from the library table in a reader tab, in
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 [US1] Serve every stored PDF's bytes at `/pdf/<key>.pdf` and its reader page
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 [US1] Show the same paper, at its recorded page, when `/read/<key>` is
  - Acceptance: see spec.md and plan.md

### U09 (T009) — 1h [standard]
- [x] T009 [US1] Keep the local reader and PDF addresses apart from the original PDF
  - Acceptance: see spec.md and plan.md

### U10 (T010) — 1h [standard]
- [x] T010 [US1] Load the capture's `reader_url` in the desktop window, reload it, and
  - Acceptance: see spec.md and plan.md

### U11 (T011) — 1h [standard]
- [x] T011 [US2] Stop the launch when the rebuild fails: message on stderr, critical
  - Acceptance: see spec.md and plan.md

### U12 (T012) — 1h [standard]
- [x] T012 [US2] Rebuild before start when the stamp differs from
  - Acceptance: see spec.md and plan.md

### U13 (T013) — 1h [standard]
- [x] T013 [US2] Show "Math PDF Reader is not serving" and the report on the window's own
  - Acceptance: see spec.md and plan.md

### U14 (T014) — 1h [standard]
- [x] T014 [US2] Name, in each `StartFailure` report, the cause and a remedy that
  - Acceptance: see spec.md and plan.md

### U15 (T015) — 1h [standard]
- [x] T015 After T016-T019, run `just provision` and do the installed checks in
  - Acceptance: see spec.md and plan.md

### U16 (T016) — 1h [standard]
- [x] T016 [US2] Run `scripts/launch` itself with a scratch `HOME` and
  - Acceptance: see spec.md and plan.md

### U17 (T017) — 1h [standard]
- [x] T017 [US2] Add start-failure cases to `tests/desktop_workflow.py`, in the
  - Acceptance: see spec.md and plan.md

### U18 (T018) — 1h [standard]
- [x] T018 [US2] Change the `NoWebBundle` report in `desktop/src-tauri/src/lib.rs:102-106`
  - Acceptance: see spec.md and plan.md

### U19 (T019) — 1h [standard]
- [x] T019 [US1] Make `capture` in `tests/desktop_workflow.py` return the capture
  - Acceptance: see spec.md and plan.md
