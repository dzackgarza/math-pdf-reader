# Tasks for [Workflow-owned commits and pushes](https://github.com/dzackgarza/math-pdf-reader/issues/73)

<!-- itree-task-document:v1:start -->
## Milestone v1.1: The repository documents state who commits and pushes
Deliverable: AGENTS.md and README.md tell an agent that the Spec Kit workflow commits and pushes, as the hooks of this repository enforce.
Inspect: `git config --get speckit.nativeGit` prints true; `git log --format=%B origin/main` shows a Spec-Kit-Tasks trailer for T001 and for T002; AGENTS.md has the section "Workflow-owned Git checkpoints" that the refusal of a hand commit names.
Acceptance: just test-push
### Unit 1: T001
Paths: AGENTS.md
Budget: 1h
- [ ] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"pending":"commit of the unit"}
    goals = []
    description = "In AGENTS.md, add the section Workflow-owned Git checkpoints, and change the paragraph in Provisioning and the paragraphs in Focused test feedback as the Design table of plan.md states. (FR-008, User Story 3)"
    acceptance = "AGENTS.md has the section that the refusal of the commit hook names. The section states what the agent does at a checkpoint, the two exceptions, the setting of each clone and the checkout on main, and links the runbook. No sentence of AGENTS.md tells an agent to commit or push assigned work by hand. Each sentence that FR-003 quotes is in AGENTS.md word for word."
### Unit 2: T002
Paths: README.md
Budget: 1h
- [ ] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = []
    evidence = {"pending":"commit of the unit"}
    goals = []
    description = "In README.md, change the row just test-push and the paragraph in Focused development checks that tells the reader to commit before the focused case, as the Design table of plan.md states. The paragraph links the section Workflow-owned Git checkpoints of AGENTS.md from T001. (FR-008, User Story 3 scenario 4)"
    acceptance = "The rows just test-commit and just test-push agree with the recipes of the justfile. The paragraph tells how a run prepares changed build inputs before the focused case. No sentence of README.md tells the reader to commit assigned work by hand."
<!-- itree-task-document:v1:end -->
