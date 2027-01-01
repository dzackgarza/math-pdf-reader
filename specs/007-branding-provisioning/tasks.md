<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Math PDF Reader Identity and Provisioning

- **Feature:** `007-branding-provisioning`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Math PDF Reader Identity and Provisioning
- **Deliverable:** Tasks: Math PDF Reader Identity and Provisioning
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 35h

### U01 (T001) — 1h [standard]
- [x] T001 Add `tests/launch.test.ts` with a scratch git worktree of the checkout, scratch
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 [P] [US1] Name the window and the product "Math PDF Reader" in
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 [P] [US1] Name the dialogs and the tray items "Math PDF Reader" in
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 [P] [US1] Name the launcher and autostart entry `Name=Math PDF Reader` in
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 [P] [US1] Name both extensions "Math PDF Reader" in `wxt.config.ts:41`
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 [P] [US1] Title the library, the window failure page, the popup and the
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 [US1] Name Math PDF Reader in the popup's report of a foreign service on the
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 [US1] Name Math PDF Reader in the rebuild terminal title and in the launcher
  - Acceptance: see spec.md and plan.md

### U09 (T009) — 1h [standard]
- [x] T009 [US1] Show no compatibility identifier as the product name or as a command
  - Acceptance: see spec.md and plan.md

### U10 (T010) — 1h [standard]
- [x] T010 [US2] Exclude `src/extension/**` and `wxt.config.ts` from the application
  - Acceptance: see spec.md and plan.md

### U11 (T011) — 1h [standard]
- [x] T011 [US2] Rebuild before the launch when the binary or the stamp is missing or the
  - Acceptance: see spec.md and plan.md

### U12 (T012) — 1h [standard]
- [x] T012 [US2] On a failed rebuild, keep the output in the terminal, send a critical
  - Acceptance: see spec.md and plan.md

### U13 (T013) — 1h [standard]
- [x] T013 [US2] With an unchanged stamp, start the installed binary with no rebuild in
  - Acceptance: see spec.md and plan.md

### U14 (T014) — 1h [standard]
- [x] T014 [US2] Hash the input before the build and write the stamp as the last install
  - Acceptance: see spec.md and plan.md

### U15 (T015) — 1h [standard]
- [x] T015 [US2] Serialize two concurrent launches with the lock in
  - Acceptance: see spec.md and plan.md

### U16 (T016) — 1h [standard]
- [x] T016 [US3] Keep extension provisioning a separate explicit recipe that does nothing
  - Acceptance: see spec.md and plan.md

### U17 (T017) — 1h [standard]
- [x] T017 [US3] Report each provisioned extension version at `/status` and serve the
  - Acceptance: see spec.md and plan.md

### U18 (T018) — 1h [standard]
- [x] T018 [US3] Refuse every capture and Send tabs from a build whose version differs
  - Acceptance: see spec.md and plan.md

### U19 (T019) — 1h [standard]
- [x] T019 [US3] Show This build, Provisioned and Replacement in the popup of a stale
  - Acceptance: see spec.md and plan.md

### U20 (T020) — 1h [standard]
- [x] T020 [US3] Show the badge `OLD` with the replacement as its title for a stale
  - Acceptance: see spec.md and plan.md

### U21 (T021) — 1h [standard]
- [x] T021 [US3] Run the server and report `null` for each browser that has no
  - Acceptance: see spec.md and plan.md

### U22 (T022) — 1h [standard]
- [x] T022 [US3] After the matching build replaces a stale one, the same PDF navigation
  - Acceptance: see spec.md and plan.md

### U23 (T023) — 1h [standard]
- [x] T023 Remove `scripts/amo_signed.py` and `scripts/firefox-policy.sh` from the
  - Acceptance: see spec.md and plan.md

### U24 (T024) — 1h [standard]
- [x] T024 Test the launcher in `tests/launch.test.ts` (T001 harness): changed source
  - Acceptance: see spec.md and plan.md

### U25 (T025) — 1h [standard]
- [x] T025 Keep the failure of the last rebuild after its terminal closes, and show it in
  - Acceptance: see spec.md and plan.md

### U26 (T026) — 1h [standard]
- [x] T026 Report the Provisioning State of the app build (current, stale, failed) and of
  - Acceptance: see spec.md and plan.md

### U27 (T027) — 1h [standard]
- [x] T027 Report a missing extension provisioning in the extension: when `/status`
  - Acceptance: see spec.md and plan.md

### U28 (T028) — 1h [standard]
- [x] T028 Refuse extension provisioning when the extension input is not committed, and
  - Acceptance: see spec.md and plan.md

### U29 (T029) — 1h [standard]
- [x] T029 Provision each browser's build without a dependency on the other browser's
  - Acceptance: see spec.md and plan.md

### U30 (T030) — 1h [standard]
- [x] T030 Test a stale build in `tests/capture-e2e.test.ts` for Chrome and Firefox: give
  - Acceptance: see spec.md and plan.md

### U31 (T031) — 1h [standard]
- [x] T031 Test the product name on each surface: `productName` and the window title in
  - Acceptance: see spec.md and plan.md

### U32 (T032) — 1h [standard]
- [x] T032 Give the tray icon the title and tooltip "Math PDF Reader" in
  - Acceptance: see spec.md and plan.md

### U33 (T033) — 1h [standard]
- [x] T033 Remove the visible compatibility identifiers given as commands: the popup's
  - Acceptance: see spec.md and plan.md

### U34 (T034) — 1h [standard]
- [x] T034 Rename "the bucket" in user-visible strings to "Math PDF Reader" (owner decision in plan.md):
  - Acceptance: see spec.md and plan.md

### U35 (T035) — 1h [standard]
- [x] T035 Name the CI case of each scenario in `specs/007-branding-provisioning/quickstart.md`,
  - Acceptance: see spec.md and plan.md
