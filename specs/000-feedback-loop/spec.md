# Feature Specification: Feedback loop of work on math-pdf-reader

**Feature Branch**: `000-feedback-loop`
**Created**: 2026-12-12
**Status**: Draft
**Input**: The shared constitution defaults require one specification per Spec Kit setup for the feedback loop of work on the repository: what the focused loop runs, its process bound, how each run records its timing, and the triage of a loop that gets slow. This repository's constitution ("Development Workflow") states that the agent runs one focused test in the edit loop and that the hooks and CI run every other check; `AGENTS.md` ("Focused test feedback") states the bound and the preparation rule. This specification records the recipes that carry them.

## Current state (measured at 4c1a506)

| Recipe | What it runs | Bound |
|---|---|---|
| `just test-file FILE [TEST_NAME]` | `ai-test-focus` with `--runner bun`, or `--runner pytest` for a `.py` file after `scripts/test-runtime.py check python`; `tests/connector_workflow.py` and `tests/desktop_workflow.py` run in a private network namespace | 60 s (ai-test-focus default) |
| `just check-reader-tabs CONFIG [EXPECTED]` | TLC on `specs/008-reader-workspace-architecture/ReaderTabs.tla` with one configuration; fails when the exit code is not the expected one | 60 s |
| `just check-zotero-send CONFIG [EXPECTED]` | the same on `specs/006-zotero-transfer/ZoteroSend.tla` | 60 s |
| `just machine [CONFIG] [EXPECTED]` | the same on `specs/010-transactional-store/Publication.tla`; the configuration is `Publication` when none is named | 60 s |
| `just test-commit` (pre-commit hook; the commit step of the workflow starts it) | `ai-review-ci local-check --scope staged`, then `just test-prepare web` (prepares the generated Python models, the server and the web assets, reusing unchanged outputs), then a comparison of `src/pdfbucket/wire.py` with the staged file | none stated |
| `just _prepare-test` (private; the workflow choice `prepare_focused` on a route with no task list; a planned unit runs the recipe of its committed line `Focused preparation:`) | `just test-prepare web` | none stated |
| `just test-push` (pre-push hook; the push step of the workflow starts it) | `just test-prepare web`, then `ai-review-ci local-check --scope push` (syntax, and the fewest tests that can refute the change). It builds no release app, because a push check runs no desktop scenario: `just test-desktop` prepares that build for the case that reads it, and CI runs all desktop scenarios, then `bun run typecheck` (all five TypeScript projects) | none stated |
| `just test-ci` | web and desktop preparation, the comparison of `src/pdfbucket/wire.py` with the checked-out file, `tests/contract_propagation.py`, two runtime-freshness cases, `bun run typecheck`, prior-name check, `just machine`, the six `check-reader-tabs` and the three `check-zotero-send` configurations, shared `bun-python.just test-ci`, Rust fmt/clippy/test, two connector cases, the desktop workflow, `test-assistant-live` (240 s, needs the configured provider). `QC_PART` selects the share of one CI job: `checks` (the generated models, types, names and machines, the central checks without the test suites, contract propagation, the server runtime-freshness case and the connector cases), `tests-I-of-N` (a shard of the central test suites) or `rust` (Rust and the desktop workflow, whose release app is built without link-time optimization). A push runs one case for each claim (`tests/weekly.ts`) and leaves `test-assistant-live` out; the weekly run of the same workflow has every case | none stated |
| CI (`.github/workflows/qc-push.yml`) | shared `_qc.yml` with `tier: test-ci` and `enforcement: correctness` on every push to main, with the parts of `test-ci` in parallel jobs and a last job that reads the coverage of all test shards together: the run fails when a check of the class `correctness` fails, and records a failed `debt` check in its artifact | the run ends inside 10 minutes ([#81](https://github.com/dzackgarza/math-pdf-reader/issues/81)) |
| `just test-zotero-live` (private) | `bun run test:zotero-live` (`tests/server-send-live.ts`) against the real local Zotero write API | 180 s per test; not run by CI |

## User Scenarios & Testing

### User Story 1 - One focused test in the edit loop (Priority: P1)

**Acceptance Scenarios**:

1. **Given** prepared server and web assets, **When** the agent runs `just test-file tests/<name>.test.ts [TEST_NAME]`, **Then** the run ends inside 60 s or is killed at 60 s, its complete output is saved, and a name that matches nothing fails.
2. **Given** stale inputs or outputs, **When** a focused test runs, **Then** it rejects them; no test preload installs or builds (`AGENTS.md`).
3. **Given** a shell that has the provider keys, **When** a test captures a PDF through the harness, **Then** the plugins that the server starts have none of those keys.

### User Story 2 - The hooks and CI run every other check (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a push to main, **When** CI runs, **Then** `just test-ci` runs on the pushed revision and owns acceptance of user-visible behaviour (constitution, "Development Workflow").

### User Story 3 - The workflow commits and pushes (Priority: P1)

The agent hands over a finished unit and does not run `git commit` or `git push`. The change lands through the open Spec Kit run.

**Acceptance Scenarios**:

1. **Given** a run whose task list has two units, **When** the agent finishes each unit and advances the run, **Then** the workflow makes one commit for each unit, and pushes to main when the milestone is complete.
2. **Given** a staged change of a file that is not Markdown, **When** an agent runs `git commit` by hand without `SPECKIT_TRIVIAL=1`, **Then** the commit hook refuses the commit and names the section "Workflow-owned Git checkpoints" of `AGENTS.md`, also while a run is open.
3. **Given** a trivial task, **When** the agent sets `SPECKIT_TRIVIAL=1` for its commit and for its push, **Then** the hooks admit both and run their checks.
4. **Given** a unit that changes a build input, **When** the agent chooses `prepare_focused`, **Then** the workflow prepares the assets, and the focused test runs before the unit has a commit.

## Requirements

### Functional Requirements

- **FR-001**: The focused command MUST be `just test-file FILE [TEST_NAME]`, bounded at 60 s. *Current state: met.*
- **FR-002**: Focused tests MUST NOT install or build, and MUST reject stale inputs and outputs. *Current state: met as stated in `AGENTS.md`; preparation runs in the commit hook, and through `prepare_focused` before the commit.*
- **FR-003**: The commit hook prepares the server and web assets (`AGENTS.md`: "Each commit prepares the server and web assets used by focused tests"; "Checkpoint commits build the server"). *Current state: met. This is a deliberate repository rule that departs from the shared default that checkpoint hooks build nothing; the repository rule governs here.*
- **FR-004**: CI MUST run `just test-ci` on every push to main. *Current state: met.*
- **FR-005**: Each test run MUST record its timing durably (shared default; the constitution has no timing article). *Current state: `ai-test-focus` records each focused run, and each commit step of the workflow puts the finished records in Git under `records/timing/`. The shared hooks keep their durations in `<git-common-dir>/ai-review-ci/timing/hooks.jsonl`, outside Git. `test-ci` keeps no repository record. [ai#84](https://github.com/dzackgarza/ai/issues/84) owns the open part.*
- **FR-006**: A slow loop is triaged from recorded timings before it is optimised (shared default).
- **FR-007**: The bucket server that `tests/bucket.ts` starts MUST NOT get a provider key of the test process (`MISTRAL_API_KEY`, `MINERU_API_KEY`, `MINERU_API_TOKEN`, `GEMINI_API_KEY`), because the server gives its environment to each plugin, and a capture can start plugins. A test that runs a provider plugin against a local server gives that plugin a fixture key through the `env` option of `serveBucket`. The names leave the inherited environment before that option applies, the order of tox's [`disallow_pass_env` and `set_env`](https://github.com/tox-dev/tox/blob/main/docs/reference/config.rst). CI gives a provider key only to a job that is a live check. *Current state: no job gets one.*
- **FR-008**: The Spec Kit workflow MUST make the commits and pushes of assigned work, and the hooks MUST refuse a commit or a push made by hand. The exceptions are a trivial task with `SPECKIT_TRIVIAL=1` and a change of Markdown files only. The Git setting `speckit.nativeGit` puts this in force; each clone sets it once with `git config speckit.nativeGit true`, and the worktrees of a clone share it. A unit lands only from the checkout whose `HEAD` is `main`. The owner of the procedure is the runbook section [Native Git checkpoints](https://github.com/dzackgarza/ai/blob/main/spec-kit/workflows/README.md#native-git-checkpoints); `AGENTS.md` states what the agent does at a checkpoint and links it. *Rationale: a separate step that lands accepted work is the pattern of a [merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue), and a [`pre-commit` hook](https://git-scm.com/docs/githooks#_pre_commit) that fails aborts the commit. A copy of the procedure in this repository would drift from its owner.*

## Success Criteria

- **SC-001**: Every focused run ends inside 60 s.
- **SC-002**: Every push to main has a `test-ci` result for that revision.

## Assumptions

- `test-assistant-live` in CI depends on the configured assistant provider being reachable. When a turn gives no answer, the test fails with the result that the assistant recorded for the turn (the type, status and message of the error, or the finish reason of a turn without text), so the log separates a provider refusal from a wrong answer. `test-zotero-live` stays out of CI because it writes to a real local Zotero library.
