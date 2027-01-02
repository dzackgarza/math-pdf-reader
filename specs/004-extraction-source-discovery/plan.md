# Implementation Plan: Structured Extraction and Source Discovery

**Branch**: `004-extraction-source-discovery` | **Date**: 2026-11-22 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/004-extraction-source-discovery/spec.md`

## Summary

Make extraction source-aware and make arXiv discovery actionable. The server will
enforce provider eligibility and authoritative-output rules, while a user-chosen arXiv
match will support an explicit promotion transition: the arXiv PDF replaces the
captured PDF under its existing key, captured provenance remains in historical
lineage, and recovery/extraction operate on the arXiv source. Filing and reading
state stay attached to the key. Promotion commits the replacement atomically.
The UI shows progress and the result of that action.

After capture or replacement commits the PDF, start extraction on that revision in the background. Preserve completed work across restarts. For an arXiv PDF, run the source plugin for its version first. Exit code 2 confirms that arXiv has no TeX source, so the server then runs eligible configured OCR or document-structure commands in order until one succeeds. Other source failures stop enrichment and remain visible on the item. Non-arXiv PDFs use the configured OCR commands. Reuse the extraction runner and its provenance check at publication.

## Technical Context

**Language/Version**: Rust 2021 server, TypeScript 5.x web client, Python 3.14 extraction plugins

**Primary Dependencies**: Axum, reqwest, quick-xml, Zod, Bun/Vite, external extraction commands

**Storage**: Folder-backed PDF store with provenance embedded in PDFs, derived index export,
and filing/organization documents

**Testing**: Bun contract/integration tests, Rust unit tests, global QC recipes through just

**Target Platform**: Linux desktop app and its local HTTP server

**Project Type**: Desktop application with embedded web UI and local API

**Performance Goals**: Discovery and promotion must provide visible progress/failure;
provider execution remains bounded by configured download/plugin timeouts; the fixture
corpus must prove at least 95% known-match ranking and the UI must expose extraction
readiness/failure within 10 seconds after extraction job completion

**Constraints**: Keep captured provenance as historical lineage. Ordinary
hash-safe recovery rejects changed bytes. The app uses no provider SDKs or
credentials and accepts no generic PDF text dump as an authoritative extraction.
Failures are explicit.

**Scale/Scope**: One local library per desktop installation; at most a small ranked
candidate set per discovery request; one historical source lineage per promoted paper;
at least 20 deterministic known-match discovery fixtures

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

* **Provenance**: PASS. The arXiv PDF carries its own embedded provenance. The captured
  URL, capture time, and original SHA-256 remain in historical lineage.
* **Authoritative extraction**: PASS. arXiv LaTeX remains authoritative for promoted arXiv
  items; non-arXiv items require a true OCR/document-structure provider.
* **Fail loudly**: PASS. Invalid candidates, unavailable providers, malformed source, and
  failed promotion produce explicit errors and no authoritative partial result.
* **Real-boundary tests**: PASS after the fixture-boundary design below is implemented.
  Production candidate validation remains restricted to HTTPS arXiv hosts; tests use a
  deterministic HTTP boundary that serves an arXiv-shaped fixture without weakening
  production validation.
* **Workflow**: PASS. Implementation uses failing focused tests first and repository
  just/QC recipes for validation.

## Project Structure

### Documentation

```text
specs/004-extraction-source-discovery/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── source-discovery-api.md
└── tasks.md
```

### Source Code

```text
server/src/
├── arxiv.rs
├── extractions.rs
├── imports.rs
├── organization.rs
├── source_routes.rs
├── store.rs
└── contract.rs
src/contract/
├── extraction.ts
└── library.ts
src/web/
├── Workspace.tsx
├── libraryActions.ts
└── components/
    ├── ExtractionRunner.tsx
    └── InspectorPanel.tsx
plugins/manifests/extractions.json
src/pdfbucket_extractors/
├── chunks.py
├── pages.py
├── mineru_precise.py
├── mineru_flash.py
└── mistral_ocr.py
tests/
├── server-extractions.test.ts
├── test_chunks.py
├── test_mineru_flash.py
├── test_mineru_precise.py
├── test_mistral_ocr.py
├── server-sources.test.ts
├── capture-contract.test.ts
└── fixtures/
```

**Structure Decision**: Extend the existing Rust local server, shared Zod/Rust contracts,
React inspector/extraction controls, manifest-driven plugins, and Bun integration fixtures.
No new service or storage subsystem is introduced.

## Shared Chunk Extraction

`chunks.py` owns the sequence for one PDF (FR-027 to FR-031): split at the caller's ranges, reuse
a stored result, call the provider, check the answer, publish the result with one rename, and
name each failed chunk. It is an ordinary sequential function, not a queue or a service. A
provider is five functions and two names. `tenacity` does the waits and repeats. `mineru_precise.py`
and `mistral_ocr.py` keep what is specific to their service and write the output of the reader.
`mineru_flash.py` calls the Flash function of the SDK with the same waits (FR-032).

Each command turns a failure into its message and exit code 1. The server puts that text in the
extraction panel, as before. No change of the server, the web client or the manifest is needed.

## Required State Transition

Promotion has one durable lineage record:

```text
captured paper (PDF, original URL and hash, filing, reading state)
  -> candidate chosen by the user from the ranked discovery results
  -> source fetched and verified as an arXiv PDF
  -> replacement PDF and provenance staged under the existing key
  -> document directory exchanged atomically
  -> old PDF and extraction retired from the active store
```

The lineage contains `originalKey`, `originalProvenance`, `preferredKey`,
`discoveredSourceUrl`, and `promotedAt`. Both key fields name the same paper.
The current arXiv PDF embeds that lineage. Repeated promotion for the same
identifier/version returns the existing key. Recovery starts with the arXiv URL.
A failed promotion leaves the captured PDF and its extraction in place. An arXiv
PDF whose original bytes already belong to a different stored key causes a
conflict; the app does not merge independent filing records.

## Extraction activity and recovery

[Issue #89](https://github.com/dzackgarza/math-pdf-reader/issues/89) covers
FR-033 through FR-035 for user stories 1 and 4. The repair preserves the
provider eligibility, failure and automatic enrichment rules in FR-001,
FR-003 and FR-020.

In the Chromium regression at 7a85dd9 the captured paper appeared, but its
Text cell never showed activity. The server scheduled
enrichment while Workspace knew only its own manual attempts. Always showing
a provider picker gave no evidence that a job had started.

1. Publish a snapshot through the shared event stream on connection and on
   activity changes. Use the existing per-paper lock and check the PDF revision.
   Preserve source priority and the stop on arXiv refusal. Refresh library data
   on completion so a joining window sees the same files and saved failure.
2. Derive one presentation for the row, inspector and reader. A running job
   takes precedence over an earlier failure. A failed attempt takes precedence
   over older files. Show the reason and provider choices on demand. Keep
   manual execution in details for idle and complete papers.
3. Verify in `tests/library-sources.test.ts` with a captured paper and a held
   provider. Join mid-run, open the same paper, release the failure, inspect
   the reason, retry and recover with a different provider. Confirm the same
   chat remains open and the ready paper has no Assistant notice. Exercise a
   timed-out command and check its limit. Retain file inspection and rejection
   coverage in the library screenshot scenarios.

## Fixture Boundary

The arXiv client receives a configurable API and PDF base URL in tests only. The
production configuration is fixed to HTTPS `export.arxiv.org`/`arxiv.org` hosts.
Fixture tests serve Atom metadata and a real PDF from a local HTTP publisher while
asserting that a production-style candidate with a non-arXiv host is rejected.

## Archive Contract

The arXiv source provider accepts an arXiv identifier/version, downloads the `e-print`
archive, validates that the archive is readable and contains source files, and writes:

1. the original archive as the authoritative source artifact;
2. the unpacked source files in their original directory structure;
3. publication only after retrieval and unpacking succeed.

## Complexity Tracking

| Violation in the source | Principle | Owning task |
| --- | --- | --- |
| The index gives an extraction directory without `metadata.json` a silent `document_structure`, non-authoritative default (`server/src/index.rs`). | IV. Fail Loudly | T065 |
| The page-to-extraction mapping code is still in the tree with no caller (`Store::locate`, `src/pdfbucket/locate.py`). | III. Reader Context Is Minimal and Explicit | T066 |
