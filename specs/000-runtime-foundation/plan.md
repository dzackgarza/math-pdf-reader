# Implementation Plan: Math PDF Reader Runtime Foundation

**Branch**: `000-runtime-foundation` (Spec Kit identifier; delivery stays on `main`) |
**Date**: 2026-11-25 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/000-runtime-foundation/spec.md`

## Summary

The runtime foundation is the walking skeleton: one desktop process that serves the
bucket, a window that shows the library and reader tabs, and stable local addresses for
each stored PDF and its reader page. The launcher blocks an old build. The window shows a
report page when the app cannot serve. This plan records that architecture and the tests
that exercise it: the launcher's rebuild paths, the window's failure page for a taken
port, an unmakeable library folder and a missing library page, and a reader address
loaded and reloaded in the window.

## Technical Context

**Language/Version**: Rust edition 2021 (server and Tauri shell), TypeScript with Bun
(web bundle, tests), Bash (launcher and provision scripts), Python 3.14 (desktop
WebDriver test, store commands)

**Primary Dependencies**: Tauri 2 with `tauri-plugin-single-instance`,
`tauri-plugin-dialog`, `tauri-plugin-opener`; Axum and Tokio; React and EmbedPDF in
`src/web`; Askama for the reader page template; Selenium with WebKitWebDriver and
headless Weston for the window test

**Storage**: Paper directories under `$XDG_DATA_HOME/pdf-bucket/<key>/`; the installed
runtime under `$XDG_DATA_HOME/pdf-bucket-app/` with the provision stamp
`source-fingerprint`

**Testing**: Bun real-HTTP tests against `pdf-bucket serve` (`tests/bucket.ts`);
Puppeteer reader tests in `tests/library-e2e.test.ts`; the release app driven through
its window in `tests/desktop_workflow.py` (`just test-desktop`)

**Target Platform**: The user's Linux desktop (Wayland, WebKitGTK); loopback HTTP on
the configured port (`pdf-bucket.config.json`, 8770)

**Project Type**: Desktop application with an in-process local HTTP server

**Performance Goals**: None stated by the spec

**Constraints**: The window never opens an old build and never stays blank when the
bucket cannot serve. A failure names its cause and the remedy. Reader and PDF
addresses depend only on the paper key.

**Scale/Scope**: One user, one process, one configured port; the skeleton needs one
stored PDF

## Constitution Check

*GATE: PASS before research; PASS after design.*

- **Architecture Constraints, stable URLs**: every PDF is at `/pdf/<key>.pdf` and
  every reader page at `/read/<key>` while the app runs (`server/src/reader.rs:9-15`,
  `server/src/app.rs:462-463`). This feature owns that rule.
- **Architecture Constraints, wiring only**: EmbedPDF renders in the reader
  (`src/web/reader/`); the server and shell add no viewer.
- **Principle I, provenance**: the reader keeps the original PDF URL from the PDF's
  embedded provenance apart from its local address (FR-005).
- **Principles II-V**: no obligation in this feature; features 001, 004, 005 and 009
  own them.
- **Development Workflow**: each new failure test fails before its fix. A user-visible
  change is complete only after `scripts/launch` installs the build and the behaviour
  is checked on port 8770.
- **Fail loudly**: the launcher and the window report each failure. Neither falls back
  to an old build or a blank page.

## Project Structure

### Documentation (this feature)

```text
specs/000-runtime-foundation/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/runtime.md
└── tasks.md
```

### Source Code (repository root)

```text
scripts/
├── launch               # Fingerprint check, rebuild before start, failure notification
├── source-fingerprint   # Hash of every build input
└── provision.sh         # Build, install, stamp last, start
desktop/
├── src/index.html                 # The window's own page; shows a failure report from its fragment
└── src-tauri/src/
    ├── lib.rs                     # start(), StartFailure, failure_page, show_failure, window build
    ├── process_config.rs          # EnvrcFailure from `direnv export json`
    └── follow-open-events.js      # open-reader event: show and focus the window
server/
├── src/lib.rs                     # serve(): migrate, bind, route
├── src/app.rs                     # /pdf/{file}, /read/{key}, /status, router
├── src/reader.rs                  # pdf_url_path, reader_url_path, reader page
├── src/config.rs                  # installed runtime paths (web_dir under pdf-bucket-app)
└── templates/reader.html          # Highwire tags and the reader mount
src/web/
├── tabs.tsx                       # Reader tabs opened from open-reader events
├── routes.ts                      # readerPath(key)
└── reader/                        # EmbedPDF reader; copy-link uses provenance.pdf_url
tests/
├── desktop_workflow.py            # Release app through its window
├── server-capture.test.ts         # PDF and reader addresses, unknown keys
├── server-import.test.ts          # Addresses of imported PDFs
└── library-e2e.test.ts            # Reader revisits and the copied original URL
```

**Structure Decision**: Keep the current owners. `desktop/src-tauri/src/lib.rs` owns
startup and the window's failure page. `scripts/launch` owns build freshness.
`server/src/reader.rs` owns address derivation. New tests extend
`tests/desktop_workflow.py`. `tests/launch.test.ts` exercises the launcher.

## Design

### Focused test runtime

The Bun preload owns temporary-directory isolation only. Selected extension and
contract tests run without Python or Rust setup. `just test-file FILE [TEST_NAME]`
runs one file or one literal case through the shared focused runner and keeps its
complete output. `just test-prepare server|web|desktop` prepares the actual assets
once for the selected boundary. Each target reuses current outputs and checks its
own source, dependency and output hashes; unrelated documentation and test edits
do not force a build. Preparation fixes its Cargo target directory to this checkout.
Tests reject missing, stale or replaced assets with the corresponding preparation
command. A failed preparation never writes a fresh stamp.

The commit and push hooks check changed-file syntax. CI explicitly prepares the
runtime and retains typechecking, the prior-name check, Python and Bun suites,
Rust QC and the release-desktop acceptance. Local desktop cases use a prepared
release binary in the existing private network namespace; test execution never
installs or restarts the user's app. Provision only when application inputs changed
and user-visible delivery needs verification.

Acceptance uses the committed preload regression, one real HTTP case, one real
browser case and explicit freshness checks after an affected input changes and
after a documentation edit. The initial checkpoint hook's build cost is measured
against the changed-file hook after the repair.

Validation of this repair: `b418c07` records the failing real-Bun preload
regression; the unchanged case passes through `just test-file` in 0.41 s. The
captured-PDF HTTP case passed in 2.48 s, the browser copy-link case in 7.28 s, and
the release desktop capture/open/reload case in 5.08 s. A changed Vite input and an
overwritten server binary both failed the freshness check; a documentation-only
addition stayed current. Restoring the exact input/output bytes required no build.
The staged syntax hook took 0.12 s, compared with 20.0 s before the repair; the
affected test TypeScript project passed in 3.90 s. Complete preparation/freshness
logs are in `.qc-triage/feedback-*.log`, and focused runner logs and native JUnit
reports are under `.git/ai-review-ci/test-focus/`. No full suite or installed-app
provision was part of this tooling-only repair.

The embedded-input follow-up starts from clean `2e75671`. Red checkpoint
`a89f302` exercises the real prepared-runtime CLI: changing only the embedded
configuration incorrectly left both server and desktop receipts current. The
same small regression file now rejects that change and accepts the exact restored
bytes. It also rejects a changed desktop build `PATH`, which `build.rs` embeds for
tool resolution and already declares through `cargo:rerun-if-env-changed=PATH`.
The existing target descriptor owns both input declarations; no second receipt
system is introduced. Generated contract inputs, reader templates, desktop
JavaScript, cursor images, frontend and icons were already covered by the existing
source trees. Python and web targets retain their existing receipt identities.

`just test-file tests/runtime_freshness.py` failed both cases in 1.47 s before the
fix (`run-d1gprh3h`) and passed unchanged in 3.17 s after it (`run-hcuc0lm7`), with
native JUnit and complete output under `.git/ai-review-ci/test-focus/`. Explicit
server preparation took 6.81 s and release desktop preparation 231.23 s;
`.qc-triage/feedback-embedded-prepare-{server,desktop}.log` retains their full
output. Python and web were reused. CI runs each receipt case immediately after
its corresponding preparation. The prior application scenarios remain valid;
this change alters test freshness checks and does not provision the installed app.

### Startup sequence

1. `scripts/launch` takes `launch.lock`, then compares `scripts/source-fingerprint`
   with the stamp. If the stamp differs or is absent, or the binary is missing, it runs
   `just provision-for-launch` in a kitty terminal. If that run fails, the launcher
   prints the cause, sends a critical notification and exits 1. It does not start the
   installed binary.
2. `scripts/provision.sh` writes the stamp last, so an incomplete install never matches.
3. The binary starts `pdf_bucket::serve` in-process (`start()` in `lib.rs`). The
   result is either a bound origin or a `StartFailure`: a blocked `.envrc`, a data root
   that cannot be made, a missing web bundle, a bad port, or a bind or migration error.
4. The window opens on its own page, `desktop/src/index.html`. After the first load it
   goes to the bucket origin, or to its own page with the percent-encoded report in the
   fragment. The page shows "Math PDF Reader is not serving" and the report.
5. If the server task ends later, `show_failure` takes the window to the same report
   page.

### Addresses

`reader_url_path(key)` and `pdf_url_path(key)` percent-encode the key. The capture
response and the `open-reader` event carry the local `reader_url` and `pdf_url`. The
original PDF URL is only in `provenance.pdf_url`, embedded in the PDF. The reader's
Copy PDF link copies `provenance.pdf_url`. The reader page's `citation_pdf_url` names
the local PDF address.

### Remedies

`StartFailure::NoWebBundle` names `just provision`. The installed app reads
`$XDG_DATA_HOME/pdf-bucket-app/dist/web` (`server/src/config.rs:84-86`), and only
`just provision` writes that copy. `just build-web` writes the checkout's `dist/web` and
does not repair the failure.

## Risks and stop rules

- A launcher test must never run the real provision against the user's home. Use a
  scratch `HOME` and `XDG_DATA_HOME`, and inject the build failure on the build command
  path.
- A window failure test needs the fixed port. It runs inside the existing
  `unshare -rn` namespace of `just test-desktop`.

## Complexity Tracking

No constitution violations.
