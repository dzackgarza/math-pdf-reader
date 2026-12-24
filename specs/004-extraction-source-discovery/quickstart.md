# Quickstart: Structured Extraction and Source Discovery

## Prerequisites

- Bun dependencies installed.
- Rust toolchain available.
- The fixture extraction manifest is available through the existing test harness.

## Validate source-aware extraction

```bash
just test-prepare server
just test-file tests/server-extractions.test.ts 'a plugin restricted to arXiv is rejected before its command runs for another source'
```

Expected outcomes: arXiv LaTeX is offered only for eligible arXiv items; non-arXiv items
do not receive it directly; failed providers remain visibly failed and produce no
authoritative extraction.

## Validate discovery and promotion

Run the capture and promotion case in `tests/server-extraction-capture.test.ts` with the local publisher and fixture manifest. Capture an arXiv PDF and an ordinary PDF. Check their paper directories for source and OCR output respectively. Promote the ordinary PDF and check that its directory contains the replacement version’s source. Each check waits for automatic publication without sending an extraction request.

```bash
just test-file tests/server-replacement.test.ts 'confident arXiv replacement keeps one filed paper and is idempotent'
```

The integration scenario must capture a non-arXiv fixture, discover candidates, choose one,
explicitly promote it, verify the same key now serves the arXiv PDF and is
arXiv-eligible, verify the captured PDF has left the active store and its
provenance survives in the new PDF's lineage. Verify that a user can select the sixth
ranked candidate. Malformed candidates and non-arXiv URLs must fail explicitly.
Repeat promotion and verify it is idempotent.
Inject a publication failure and verify the captured PDF, extraction, filing,
and reading state remain intact.
Run the same scenario with the deterministic local Atom/PDF fixture boundary; no live
network or production-host bypass is permitted in the test.

## Validate long documents

```bash
just test-file tests/test_chunks.py
just test-file tests/test_mineru_precise.py
just test-file tests/test_mistral_ocr.py
just test-file tests/test_mineru_flash.py
just test-file tests/server-extraction-providers.test.ts 'the server extracts long PDFs in chunks with the shipped providers'
```

The services are local HTTP servers with fixed data. The cases check that a rerun requests only
the failed chunk, that a refused credential stops the run, and that the server publishes every
page of a PDF that is longer than one request can take.

## CI acceptance

```bash
just test-ci
```

The commit and push hooks check syntax. They do not run this acceptance command;
the edit loop selects one affected case with the shared 60-second process budget.

The capture and promotion case in `tests/server-extraction-capture.test.ts` checks
automatic extraction in the paper directory without a user extraction request.

`tests/server-arxiv-ranking.test.ts` checks that at least 95% of the 20 or more known
papers rank first in the discovery fixture corpus. In
`tests/server-extraction-capture.test.ts`, `a failed capture extraction leaves its provider error on the readable paper`
checks that an extraction failure appears on the item while its reader and
assistant remain available.
