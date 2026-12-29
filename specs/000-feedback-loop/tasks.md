<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks for Workflow-owned commits and pushes (dzackgarza/math-pdf-reader#73)

- **Feature:** `000-feedback-loop`
- **Workflow:** `owner-sdd`

## Milestone v1.1: The repository documents state who commits and pushes
- **Deliverable:** AGENTS.md and README.md tell an agent that the Spec Kit workflow commits and pushes, as the hooks of this repository enforce.
- **Inspect:** ``git config --get speckit.nativeGit` prints true; `git log --format=%B origin/main` shows a Spec-Kit-Tasks trailer for T001 and for T002; AGENTS.md has the section "Workflow-owned Git checkpoints" that the refusal of a hand commit names.`
- **Acceptance:** `just test-push`
- **Budget:** 3h

### U01 (T001) — 1h [standard]
Paths: AGENTS.md
- [x] T001 In AGENTS.md, add the section Workflow-owned Git checkpoints, and change the paragraph in Provisioning and the paragraphs in Focused test feedback as the Design table of plan.md states. (FR-008, User Story 3)
  - Acceptance: AGENTS.md has the section that the refusal of the commit hook names. The section states what the agent does at a checkpoint, the two exceptions, the setting of each clone and the checkout on main, and links the runbook. No sentence of AGENTS.md tells an agent to commit or push assigned work by hand. Each sentence that FR-003 quotes is in AGENTS.md word for word.

### U02 (T002) — 1h [standard]
Paths: README.md
- [x] T002 In README.md, change the row just test-push and the paragraph in Focused development checks that tells the reader to commit before the focused case, as the Design table of plan.md states. The paragraph links the section Workflow-owned Git checkpoints of AGENTS.md from T001. (FR-008, User Story 3 scenario 4) *(after: T001)*
  - Acceptance: The rows just test-commit and just test-push agree with the recipes of the justfile. The paragraph tells how a run prepares changed build inputs before the focused case. No sentence of README.md tells the reader to commit assigned work by hand.

### U03 (T003) — 1h [standard]
Paths: AGENTS.md, README.md, specs/000-feedback-loop/plan.md
- [x] T003 The recipe just test-push also prepares the release desktop build since commit 5f658ca. State this in the row just test-push of README.md and in the two sentences of AGENTS.md about the push hook and the release builds, as the Design table of plan.md states. (FR-008, User Story 3 scenario 4) *(after: T002)*
  - Acceptance: The row just test-push of README.md and each sentence of AGENTS.md about the push hook agree with the recipe test-push of the justfile. Each sentence that FR-003 quotes is in AGENTS.md word for word.
