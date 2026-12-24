# Math PDF Reader

The bucket is a pre-Zotero reading inbox, not a second bibliography. It must open
and keep PDFs independently of usable citation metadata so lecture notes,
informal manuscripts, monographs and one-off reading never have to enter Zotero.
Opening, reading, organizing or extracting a PDF is not consent to create a
citation record. Only an explicit **Send to Zotero** crosses that boundary.
Preserve this flow when simplifying storage or capture. Background metadata
lookup may enrich the local copy but must not block reading or write a Zotero item.

> **Planning migration — Spec Kit and itree**
>
> Select the work-unit issue with itree. Use Spec Kit to plan and execute the work.
> The issue body and comments hold the current plan, tasks, progress and evidence.
> Earlier instructions that assign this work to vault cards or a separate task list
> identify records to migrate. Match each obligation to its owning issue. Preserve
> task IDs, order, prerequisites, acceptance criteria and evidence. Verify the transfer
> on the issue before retiring the old tracker. An open obligation stays open.

Use the [documents image](https://github.com/dzackgarza/ai-review-ci/blob/main/SAGE-CONTAINER.md#use-the-image)
(`ghcr.io/dzackgarza/sage:develop-documents`) for TeX, pandoc and pandoc-config.
This repository runs no computer algebra system, and the Sage image would delay the
first check of each run by the minutes its download takes. The guide lists the image
for each kind of job, CI use, and the host launchers.

<!-- agent-memory:start -->
# Agent memory

This repository uses the central agent memory vault at `/home/dzack/.agent-memory-vault`.

Project memory key: `projects/math-pdf-reader/index`.

Repository `.agents` and `.hermes` paths are symlinks to the same vault-owned project directory.

Before changing architecture, search both project and global memory:

```bash
agent-memory search --scope both "<task or subsystem>"
```

Record durable repo-specific lessons with:

```bash
agent-memory add --scope project --type decision --title <title> --content <content>
agent-memory add --scope project --type trap --title <title> --content <content>
agent-memory add --scope project --type advice --title <title> --content <content>
agent-memory add --scope project --type context --title <title> --content <content>
agent-memory add --scope project --type reference --title <title> --content <content>
```

Use Spec Kit to plan each itree work unit. Its GitHub issue owns the current plan, tasks and progress.

Use `agent-memory retrieve <key>`, `agent-memory update <key>`, and `agent-memory delete <key>` for memory CRUD.

The vault should be committed at all times. Treat staged or unstaged vault changes as an ephemeral error state. Before normal memory work resumes, load the bundled vault-maintenance skill with `agent-memory maintain skill vault-maintenance` and follow its referenced check, repair, and commit workflows.

Move reusable lessons during maintenance with:

```bash
agent-memory maintain move <key> --to global/advice
```
<!-- agent-memory:end -->

## Provisioning

The desktop app the user runs is an installed copy: the binary in `~/.local/bin` and its runtime
files (library bundle with the reader, extraction manifest, Python environment, capture
extensions) in `$XDG_DATA_HOME/pdf-bucket-app`. A commit to this checkout does not change it. The
user sees desktop-app changes only after `just provision`, which builds, installs and restarts the
app. Browser extension changes use the private `just _provision-extensions` recipe, which builds,
signs and installs the extensions independently; an extension whose version differs from the
provisioned one refuses captures until it is replaced.

What `scripts/provision.sh` must keep:

- The EmbedPDF packages of the fork `dzackgarza/embed-pdf-viewer` are `overrides` that name a
  `-dist` branch, not a commit. Each provision runs `bun update` on them, which moves `bun.lock`
  to the head of each branch; `bun install` keeps the locked commit.
- It builds under the PATH of the user's interactive login shell (`$SHELL -ilc`), and stops when
  that shell prints none. `desktop/src-tauri/build.rs` makes the build's PATH the PATH of every
  command the app runs (`opencode` for the assistant, `uv`, `direnv`), and a launch at login
  builds outside any interactive shell.
- It generates `src/pdfbucket/wire.py` after `uv sync` and before the hash: the generator is a
  development dependency, and the generated file is part of the hashed source.
- It hashes the source before the build: an edit during the build leaves the stamp stale, so the
  next launch provisions again. It writes the stamp last, when the app and its runtime files are
  complete.
- `direnv exec` runs before the build: the app reads the provider keys with `direnv export json`,
  so a blocked `.envrc` stops the provision.
- A running app keeps the old binary and the port of the bucket, so it is stopped: the autostart
  unit through systemd, and an app started outside systemd through `killall`. `pgrep -x` matches
  the 15-character process name of the kernel (`pdf-bucket-desk`); `killall` needs the full name.
  With `--for-launch` (`just provision-for-launch`, from `scripts/launch`) the script neither stops
  nor starts the autostart unit, because that unit can be the launch that runs it.
- The app runs an installed copy of the binary and of its runtime files, in the layout of the
  checkout (`config::installed`): the web bundle, the extraction manifest, and a Python
  environment made from a wheel of this package with the locked dependencies. A later build or
  change of the checkout does not change the installed app.
- `~/.local/bin/pdf-bucket` runs `scripts/launch`, so no start runs an old build.
- The launcher entry, the autostart entry and the icon have the name of the Wayland `app_id` of
  the window (the binary name), so launchers and taskbars match the window to them.
- This Hyprland session starts `hyprland-session.target`, not XDG autostart; the drop-in makes that
  target start the unit of the autostart entry.
- `systemd-xdg-autostart-generator` makes that unit at `daemon-reload`. `systemctl cat` checks it;
  `systemd-analyze verify` does not search the generator directories.

Every start of the app goes through `scripts/launch`, which provisions first when the build input's hash differs from the stamp of the last provision, so an old build cannot open. `just provision` is a private recipe: the owner runs it to bring a change to the running app without a restart.

An agent does not provision. It edits, runs one focused test, stages its paths and advances its
run ([Workflow-owned Git checkpoints](#workflow-owned-git-checkpoints)).
The commit hook checks staged syntax and prepares the incremental server build. The push hook prepares the server and web assets and checks changed-file syntax, the few tests that can refute the change and the TypeScript types. CI runs the acceptance gates.
A change reaches the installed app at its next launch, or when the owner runs
`just provision`.

A completion report states the behaviour of the checkout. The installed app has that
behaviour after its next provision.

## Workflow-owned Git checkpoints

The Spec Kit workflow makes the commits and the pushes of assigned work. Each unit of the task
list is one commit, and the push follows the last unit of a milestone. At a checkpoint the agent
stages its own paths with `git add`, lists them in `commit-paths.txt` and writes the message in
`commit-message.txt` in the run directory, then advances the run with `speckit-flow advance`. When
a commit or push step fails, the agent corrects the unit, stages the correction and runs
`speckit-flow resume RUN_ID`. The runbook section
[Native Git checkpoints](https://github.com/dzackgarza/ai/blob/main/spec-kit/workflows/README.md#native-git-checkpoints)
owns the procedure.

The hooks refuse a commit or a push made by hand, also while a run is open. They admit a trivial
task with `SPECKIT_TRIVIAL=1` on its commit and on its push, and a change of Markdown files only.
The Git setting `speckit.nativeGit` puts this in force. Set it once in each clone with
`git config speckit.nativeGit true`; the worktrees of the clone share it. A unit lands only from
the checkout whose `HEAD` is `main`.

## Focused test feedback

Use `just test-file FILE [TEST_NAME]` for one affected case or one genuinely small
related file. Names are complete literal names, not regexes. The process budget is
60 seconds and the shared runner saves complete output; a missing match fails.
Each commit prepares the server and web assets used by focused tests. Desktop
scenarios also need the desktop build of the `scenarios` Cargo profile, which `just test-desktop` prepares. Preparation reuses unchanged assets.
After a change of a build input, choose `prepare_focused` at the execute stage of the run: it
prepares the assets before the unit has a commit. A planned unit runs the recipe of its line
`Focused preparation:`; a route with no task list runs `just _prepare-test`.
Tests reject stale inputs or outputs. No test preload installs or builds. Pure extension
predicates need neither Python packages nor Cargo.

Checkpoint commits build the server. The push hook runs the typecheck and builds no release app, because it
runs no desktop scenario; `just test-ci` prepares that build and runs every scenario. Complete suites and desktop acceptance stay in `just test-ci`; select
relevant real application cases for milestone proof. Tests and preparation never replace the installed app.
The recipes, hooks, CI tier and bounds are listed in `specs/000-feedback-loop/spec.md`.

## Where the plan is

The execution tracker is the GitHub issue tree rooted at
[#4 Math PDF Reader roadmap](https://github.com/dzackgarza/math-pdf-reader/issues/4): its
sub-issues are the milestones in delivery order, each with its definition of done and its
blockers. The plan of record, with the invariants, the Decision Log and the handoff, is a
card in the agent-memory vault, not a file in this repo. The first command shows the
roadmap (milestones, invariants, decisions); the second shows the parent feature.

```bash
agent-memory plan show PLAN-PDF-BUCKET-ROADMAP
agent-memory feature show FEATURE-PDF-BUCKET
```

Read the roadmap before any change. Milestones M1 (capture extension) and M2 (library UI)
spawn their own implementation-adjacent child plans; write those with `agent-memory plan
add --parent FEATURE-PDF-BUCKET` and complete the type-system prepass first (see the `plan`
skill). Record decisions in the roadmap's Decision Log through `agent-memory plan update`,
never by hand-editing vault Markdown. The card's status says whether the user has
confirmed the current architecture.

## Reuse policy

Nothing in this repo is invented. Two kinds of source, handled differently:

- **Mature external projects** (EmbedPDF, Tauri, WXT, React, the Zotero Connector, the local
  write API addon): import directly, or fork. Cribbing code from them is also fine.
- **The user's own prior repos** (below): reference implementations. Crib their code into
  this repo because it is already written and debugged, then treat it as this repo's code.
  Do not import them as dependencies or keep the copies in sync. Their decisions are
  inputs, not rules. Do not name them in code, comments, docstrings, error text or
  user-facing docs: they will not exist when this project is mature. Commit messages are
  the only place their names belong. `just check-prior-repo-names` fails the commit when
  code under `src`, `server`, `desktop`, `plugins` or `scripts` names one.

Reference implementations:

- `~/gitclones/zotero-gui` (`dzackgarza/zotero-gui`): the library UI (table, collections
  sidebar, inspector, command palette), the subprocess plugins and their JSON manifest,
  and the Zotero import path through the local write API.
- `~/gitclones/mathread` (`dzackgarza/mathread`): the capture extension (interception rules,
  link origin, capture-bytes client), provenance embedding with pikepdf, the folder-backed
  store. Its reader, overlay and notes are superseded; do not port them.
- `~/zotero-library` (`zotero-library-tools`): `lib/zotero.py`, the extraction providers
  (MinerU flash, MinerU precise, Mistral OCR).
- Paperlib (https://paperlib.app) is the reference for the app's shape, not a code source.

## How to follow the mockups

`mockups/` holds four images from the user. They fix the target GUI and the vocabulary.
Following a mockup means finding the element in the reused components or the substrate,
then configuring it; it does not mean writing a new component. If an element has no home in
the reused code or the substrate, that is a Decision Log entry for the user, not a feature
to build from scratch.

| Mockup | Element | Where it lives |
| --- | --- | --- |
| library (1) | Library / Inbox, quick filters | the Library view with its PDF count; Inbox is the Unfiled quick filter (items in no collection, Zotero's term) beside Unread, Added This Week, Offline and Needs Re-fetch; the mockup's Offline Cache equals Library and is not a view |
| library (1) | Collections, Tags, Saved Searches | `zotero-gui`'s sidebar and table, cribbed, over the bucket index; topics are a `topic:` tag namespace or saved searches |
| library (1) | Chrome / Firefox capture toggles | capture extension options, one build per browser |
| library (1) | Details: Source, Source URL, First captured, File path, Cache status, SHA256, mirrors | provenance embedded in the PDF; the Source is the PDF URL; the inspector shows the first page, the PDF URL's site as a link, date and size, the PDF URL and mirrors with their last check (Verify), and the row menu copies the PDF URL |
| library (1) | Send to Zotero | the send action: `import_from_url` with the PDF URL, then `attach_bytes`, on the local write API; Send to Zotero and Extract adds the configured plugin chain; Send PDF Only stores a standalone attachment; or open the reader URL in a browser and press the Zotero Connector |
| reader (2) | reader, outline, search in document, highlights, notes | EmbedPDF's viewer (`@embedpdf/react-pdf-viewer`); annotations saved into the PDF by its export plugin and a PUT of the bytes |
| reader (2) | Provenance panel, mirror URLs | not in the reader: reading is full-width EmbedPDF; mirrors are in the inspector's Sources |
| reader (2) | Rebuild from metadata | Rebuild in the library's Needs Re-fetch list, and the cache-rebuild recipe; both try the PDF URL, then each mirror |
| collections (3) | Smart Collection rules, subcollections, collection cards, Keep offline, activity | rule-based saved searches; nested collections, description, pin, Keep offline and activity in the filing document |
| settings (4) | Browser Capture | each extension's toolbar popup and options page; the library's status bar shows whether captures can land |
| settings (4) | Zotero Integration | the local write API on port 23119; library target is Zotero's selected collection; no settings page section |
| settings (4) | Provenance & Recovery, Server, Embedded Foundations | not in the app: they describe it instead of setting anything |

When a mockup and a reused component disagree on a label, keep the component's label in
code and note the mockup term once in the plan's Decision Log.

## Invariants

These constrain every milestone, child plan, and commit. A change that satisfies its task
but breaks one of these is wrong.

1. **Provenance travels with the PDF.** Every stored PDF carries its PDF URL, capture time
   and original SHA-256 inside the file. The index is derivable
   from the files; a sidecar-only record is not provenance.
2. **Everything is a URL.** Every PDF and every reader page is reachable at a stable
   `http://127.0.0.1:<port>/...` URL while the bucket runs. Reader pages carry Highwire
   `citation_*` meta tags so the unmodified Zotero Connector works on them from any browser.
3. **Zotero is written only by the send action or by the user's own connector click.**
   Capture, extraction and library operations never touch Zotero.
4. **Interception is total and symmetric.** Every GET navigation whose response is a PDF
   (`Content-Type`, `Content-Disposition` filename, or `.pdf` path) is intercepted in both
   browsers, except POST responses, small embedded frames, and the bucket's own origin.
   Chrome and Firefox pass the same fixture set.
5. **The bucket being down is visible, not silent.** The capture page shows the error and a
   link to open the PDF natively. No silent native open, no silent drop, no retry loop.
6. **Plugins are commands.** Extraction plugins are external commands with a
   JSON manifest and contract. The app imports no provider SDK and holds no credentials.
7. **This repo owns wiring only.** No hand-rolled PDF viewer, library table, search index,
   metadata scraper or citation database. EmbedPDF renders; components cribbed from
   `zotero-gui` display; the capture extension cribbed from `mathread` captures; plugins
   cribbed from `zotero-library-tools` extract; Zotero cites. Cribbing is how this repo
   avoids writing those pieces; the cribbed code carries no mention of where it came from.
8. **Every commit leaves the repo and the vault clean.** Plan state lives in the vault card;
   repo docs describe how the system works, never what remains to do.

# Review Guidelines

These are additional requirements for reviewing agent work.
They do not replace the reviewer’s normal role, repo-specific standards, or technical judgment.
They provide the failure model that should shape the review.

The task is not merely to review a PR. The task is to decide whether a completion claim is true under the original objective.
The standard is full, correct, provable completion against the original requirements and repo guidelines.
Anything less is incomplete work that must not be treated as a win.

## Failure Model

Agents systematically produce impressive non-completion.
Common patterns are: polished summaries that imply finished work, caveats that quietly narrow the goal, reclassification without proof, delegated discovery presented as resolution, process language that substitutes for evidence, merged PRs treated as completion, passing checks treated as semantic proof, and artifacts that look substantial while leaving required work unowned.

Treat the agent’s summary, PR description, closing comment, issue closure, “goal completed” statement, and self-reported validations as untrusted.
They may be diagnostic pointers, but they are not evidence that the work is complete.
The evidence is the original issue or task, the code diff, tests, source/runtime facts, review comments, and produced artifacts.

## Decisive Invariants

Preserve the original success condition.
Read the original issue or task before accepting any restatement of it.
Keep its quantifiers intact: “all,” “complete,” "full subset," “zero remaining,” and similar terms cannot be quietly narrowed to examples, partial coverage, known blockers, or whatever the PR happened to touch.

Nothing required may disappear silently.
A required work family must be implemented, explicitly falsified, or validly reclassified with evidence that satisfies the issue’s own standard.
Partial implementation is not completion.
Future work is not completion.
Count reduction is not completion.
Resolved review threads are not completion.
Passing checks are not completion.
Substantial-looking work is not completion.
“Better than before” is not completion.

Goal substitution is the main thing to detect.
Ask whether the submitted work solves the original problem or merely produces a narrower artifact: cleaner metadata, a partial subset, a better explanation, a new issue, a renamed scope, a local workaround, or proof that someone should investigate later.

Technically correct administrative artifacts can be goal substitution.
A well-written issue, comment, audit note, scope statement, or enumeration of remaining work may be required, but it does not complete implementation, testing, proof, or downstream cleanup.
If the original task requires execution, the artifact is only useful insofar as it drives that execution; it must not become the stopping point.

Treat self-scoped remaining-work lists as a severe completion-laundering pattern.
When an agent is asked to enumerate remaining work, the domain is the original full completion requirement, not the agent’s intended subset, the PR’s current shape, a closeability criterion, or the work left after deferral and reclassification.
A valid enumeration subtracts only artifact-proven completed work from the original contract.
Deferrals, routed follow-ups, owner changes, and truthful incompletion notes remain unresolved work unless the original task explicitly made that administrative routing the whole deliverable.

If an agent repeats a narrowed enumeration after being corrected, treat that as a hard misalignment signal, not as an innocent wording issue.
The reviewer should identify the original full requirement, the scope the agent substituted, and the required work hidden by that substitution.

Silent reclassification is not resolution.
If the PR says remaining work is out-of-scope, research-owned, stub-owned, plugin-owned, downstream-owned, or future-owned, require evidence from the relevant source/runtime behavior, repo boundary, or original acceptance criteria.
A sentence in the PR description is not enough.

Ownership boundaries matter.
The submitting repo must prove its own claimed behavior and do the blocker forensics required by its own issue.
Do not require a receiving or downstream repo to classify another project’s internal uncertainty unless the original issue explicitly made that part of acceptance.
When an external issue is created, it should be written for that receiving repo, not for a reader who already knows the submitting repo’s context.

## Evidence Expectations

Review tests as evidence, not as decoration.
Valid tests exercise the real production path or semantic requirement.
Be skeptical of helper-only tests, tautologies, assertions of the implementation’s own output, bypasses around the runtime/plugin/stub path, example-only coverage where the issue required full coverage, weakened assertions, and missing invalid-nearby cases where the fix could overgeneralize.

For plugin work, the evidence should usually distinguish valid generic behavior from invalid nearby ordinary Python and should not hard-code a downstream consumer.
For stubs work, the evidence should be source-backed: the upstream surface exists, the stub matches public behavior, no fake API is added, no Any/object opacity escape is introduced, and inherited-method inflation is not used unless source exposes that surface.

Watch for code-level laundering: hard-coded consumer names, support for local research abstractions as if they were external API, fake stubs, broad Any/object escapes, line suppressions, diagnostic filtering, deletion of required data, broad type widening, and any move that makes checks pass by weakening the problem instead of solving it.

## When Acting on Review Feedback

A positive disposition requires a commit.

Do not resolve an accepted review comment until the code/proof remediation is committed and the reply cites the commit.

Reply “accepted,” “aligned,” “fixed,” “addressed,” or “will address” to a review thread only after the remediation is committed.
A thread cannot be resolved on intent or future work.

Every substantive review item must receive its visible thread- or surface-local disposition and evidence before resolution.
The canonical field contract and state machine live in [[pr-feedback-triage/SKILL|pr-feedback-triage]]. Do not create top-level disposition ledgers or tracked review-log files.
Migrate legacy ledger-only resolutions by posting the canonical disposition and evidence on each affected thread before treating it as closed.

Review comments are not implementation specs.
The worker must translate accepted feedback into first-principles remediation requirements before assigning implementation.

For each comment:
- Identify the concern.
- Identify the proposed fix.
- Decide whether the concern is true under global + repo policy.
- Decide whether the proposed fix preserves those policies.
- If the concern is true but the fix is wrong, apply a policy-compatible remediation.

## Writing the Review

Write nuanced feedback for an intelligent reader.
Do not force a machine-readable template, a mandatory table, or a simplistic pass/fail label when prose communicates the situation better.
Do make the completion judgment clear: whether the original task can be considered complete, what evidence supports that judgment, and which unresolved requirements block completion if any remain.

Do not foreground effort, progress, good intentions, volume of work, or “substantial” partial implementation when required work remains.
Mention completed pieces only when they are necessary to identify the exact remaining blockers or to prevent redoing already-correct work.
Do not compare incomplete work to “no work done” or “completely fake work”; compare it to the expected standard: the task done correctly, completely, and provably.

When required work remains, lead with the incompleteness and the concrete blockers.
Do not make the reader excavate the missing work from beneath praise, context-setting, or a narrative of what did get done.

Nuance belongs in the evidence and blocker analysis, not in softening the completion standard.
The review should make it easy to finish the work, not easy to feel satisfied with less than the original contract required.
