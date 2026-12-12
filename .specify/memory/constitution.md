<!-- Sync Impact Report: 8.1.1 to 8.1.2 (PATCH, clarification only).
Development Workflow now names specs/000-feedback-loop/spec.md, the feedback-loop
specification that the shared constitution defaults require. No principles,
requirements, or runtime behavior changed. AGENTS.md "Focused test feedback"
points to the same specification. No TODOs. -->
# Math PDF Reader Constitution

## Core Principles

### I. Provenance Travels With the PDF
Every stored PDF MUST carry its source URL, capture time, and original SHA-256 inside
the PDF itself. The index and other derived records MAY accelerate lookup, but they
MUST NOT be the sole source of provenance.

### II. Paper sources and extraction

Every paper directory MUST contain its current PDF, including before enrichment and
after a failed extraction. The assistant can read that PDF without an extraction.
When the user explicitly promotes a confident arXiv match, the arXiv PDF MUST replace
the captured paper under the same key. The old PDF and its extraction leave the active
store after success. Preserve the captured provenance as historical lineage in the
replacement PDF. A failed promotion MUST leave the captured paper intact. Recover a
promoted paper from its arXiv source first. For arXiv enrichment, download the
versioned source archive and preserve its files, paths and bytes. The authored
LaTeX is the authoritative extraction, and the assistant reads those files directly.
For a non-arXiv paper or an arXiv version whose source is confirmed absent, enrich
the PDF with structured Markdown from an eligible OCR or document-structure
provider such as MinerU Flash or Mistral OCR. A source service refusal or malformed
archive MUST remain a visible failure and MUST NOT start OCR.
The app MUST start this enrichment without a user action for every captured paper
and after every successful promotion, so that the paper directory holds the most faithful source that exists for the paper.

### III. Paper directory and reader context

The app MUST open the assistant in the paper directory. The assistant chooses how to
discover and inspect files with its own tools, including shell commands. For example,
it can search a Markdown extraction and use `sed` to read the surrounding passage.
New files MUST be visible in the same conversation without registration or refresh.
For a question about the displayed page, supply the exact reader page number. An
extraction whose provider reports the PDF page of each block MUST write its Markdown
with a page anchor before each page. When the Markdown has the anchor of the
displayed page, the app MUST name the file and the lines of that page. Otherwise
the app MAY add a short, labeled snippet from that page as a search hint, and the
assistant locates the corresponding passage itself. The assistant checks the
passage against a paper artifact.

### IV. Source fidelity and failures

The assistant reads the most faithful source that the paper directory holds. The
session instructions MUST state this order:

1. the authored arXiv LaTeX files, when available;
2. structured Markdown from an OCR or document-structure provider;
3. the pages of the PDF, when no complete extraction exists.

Text-layer output from `pdftotext`, PyMuPDF and equivalent tools loses mathematical
layout and reading order. It is never a reading source, including for a paper that
has no extraction. Its sole use for assistant context is the page-correlation hint
when the Markdown extraction has no anchor for the displayed page: it helps the
assistant find the passage of that page in the reading source.
Answers and quotations MUST be grounded in the most faithful source that holds the
passage. The PDF remains the check when OCR or document conversion loses information. A
missing extraction MUST leave the PDF and session available. If the assistant cannot
read the available sources, it MUST report that limitation. Failed extractions MUST
report the failure and preserve the last complete result.

### V. Tests prove the real boundary

Acceptance tests MUST open a PDF-only paper, verify access to the original, and
exercise the reader's own tools in an enriched paper directory, including a real
shell read. Add a file after the chat opens and verify the same chat reads it.
Use a page whose text layer garbles a formula. Verify the displayed page number,
then require an answer supported by the passage in the paper artifact. A quotation
copied from the hint cannot establish source fidelity.

## Architecture Constraints

The bucket is the reading inbox before Zotero. It accepts PDFs without usable
bibliographic metadata, including lecture notes and informal monographs. Reading
a PDF does not make it a reference worth keeping. Capturing, reading, filing and
extracting PDFs create no Zotero record; only a deliberate transfer adds a document
to the citation store. Optional, non-writing metadata lookup may enrich a local
copy without making Zotero a prerequisite for opening it. The distinction concerns
who decides what enters the bibliography, not how long a PDF stays in the bucket.

The application owns wiring only. EmbedPDF renders PDFs; extraction plugins are
external commands described by JSON manifests; Zotero remains the citation store;
the bucket remains the reading store. Every PDF and reader page MUST remain reachable
through a stable local HTTP URL while the app runs.

## Development Workflow

Changes MUST preserve the constitution's source-of-truth and fail-loud rules. New
behavior requires a failing focused test before implementation, followed by the
smallest implementation that makes it pass and the applicable repository QC gates.
Every check is automated; no check is a manual step. The agent runs one focused
test in the edit loop. The commit hook, the push hook and CI run every other check,
and CI owns acceptance of user-visible behavior. The normal launcher installs a new
build at the next start of the app.
The recipes that carry the edit loop, the hooks and CI, their bounds and their timing
records are in [`specs/000-feedback-loop/spec.md`](../../specs/000-feedback-loop/spec.md).

## Governance

This constitution governs repository architecture and supersedes convenience-driven
runtime behavior. Amendments MUST be made through Spec Kit, include a Sync Impact
Report, increment the semantic version, and preserve the rationale for each changed
principle. Version increments use MAJOR for removed or redefined governance, MINOR for
added or materially expanded guidance, and PATCH for non-semantic clarification.
Reviews and implementation plans MUST check compliance with these principles;
unresolved violations block completion rather than becoming future work.

**Version**: 8.1.2 | **Ratified**: 2026-11-22 (original adoption date unavailable; first verified repository baseline) | **Last Amended**: 2026-12-12
