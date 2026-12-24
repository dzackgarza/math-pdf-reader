# Implementation Plan: The workflow commits and pushes

**Date**: 2026-12-24 | **Spec**: [spec.md](spec.md), User Story 3 and FR-008 | **Issue**: [#73](https://github.com/dzackgarza/math-pdf-reader/issues/73)

## Summary

This plan covers User Story 3 and FR-008. The other requirements of the specification have their implementation.

The Git setting `speckit.nativeGit` is `true` in this clone. The shared hooks and the native steps of the workflow exist in their own repositories, and they refuse a hand commit now. `AGENTS.md` and `README.md` tell the agent to stage its paths and to advance its run.

## Technical Context

- **Changed files**: `AGENTS.md`, `README.md`.
- **Unchanged**: the recipes of the `justfile`, the shared hooks, CI, tests and app code. The public recipes are focused checks; `test-commit`, `test-push` and `test-ci` are private.
- **Owner of the procedure**: the runbook section [Native Git checkpoints](https://github.com/dzackgarza/ai/blob/main/spec-kit/workflows/README.md#native-git-checkpoints).

## Constitution Check

PASS. The constitution says in "Development Workflow" that the agent runs one focused test and that the hooks and CI run every other check. The change keeps that rule. It names who starts the hooks.

## Design

| File | Text | Change |
| --- | --- | --- |
| `AGENTS.md` | new section "Workflow-owned Git checkpoints" | The name is the one that the refusal of the hook gives. The section says that the workflow commits and pushes, what the agent does at a checkpoint (stage its paths, write `commit-paths.txt` and `commit-message.txt` in the run directory, advance the run), the two exceptions of FR-008, the setting of each clone, and that a unit lands from the checkout on `main`. It links the runbook. |
| `AGENTS.md` | "Provisioning", the paragraph that starts "An agent does not provision" | The agent edits, runs one focused test and advances its run. |
| `AGENTS.md` | "Focused test feedback" | It adds `prepare_focused` as the way to prepare changed build inputs before the commit: a planned unit runs the recipe of its line `Focused preparation:`, and a route with no task list runs `just _prepare-test`. The two sentences that FR-003 quotes stay word for word. |
| `AGENTS.md` | the sentences about the push hook in "Provisioning" and "Focused test feedback" | The push hook prepares the web and desktop assets and checks the changed files, as the recipe `test-push` has it. The release desktop build is not a check of CI alone. |
| `README.md` | "Commands", row `just test-commit` | It adds the comparison of `src/pdfbucket/wire.py` with the staged file. |
| `README.md` | "Commands", row `just test-push` | The row lists the preparation of the web and desktop assets, the syntax check, the changed test files and the TypeScript types, as the recipe has them. |
| `README.md` | "Focused development checks", the paragraph that starts "Each commit prepares" | It replaces the instruction to commit first with `prepare_focused` in a run, and links the section "Workflow-owned Git checkpoints" of `AGENTS.md` for the two cases. |

Alternatives: a copy of the runbook procedure in `AGENTS.md` would drift from its owner; the setting with no text would leave an instruction that the hook refuses.

## Units

Milestone v1.1 has three units, and each unit is one commit. The push follows the second unit, and then the third. The budget of each unit is one hour.

1. `AGENTS.md`. It needs the setting and the hooks, which are in force.
2. `README.md`. Its paragraph links the section that the first unit adds.
3. `AGENTS.md`, `README.md` and this plan. The recipe `test-push` got the desktop preparation after the second unit landed.

A person inspects the milestone in this way: `git config --get speckit.nativeGit` prints `true`; `git log` on `origin/main` shows one commit with a `Spec-Kit-Tasks` trailer for each unit; the section that the refusal of a hand commit names is in `AGENTS.md`.

The run that lands these units is the acceptance of User Story 3, scenario 1. The refusal of a hand commit with the setting in force is the acceptance of scenario 2; [issue #73](https://github.com/dzackgarza/math-pdf-reader/issues/73#issuecomment-8026476692) has its log text.
