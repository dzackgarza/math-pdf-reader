# Data Model: Assistant Paper Sources and Page Context

## Stored Paper

- **Key**: The existing bucket item key; identifies the PDF in every assistant route.
- **Document directory**: `<root>/<key>/`; the paper's only current artifact directory.
- **PDF path**: `<root>/<key>/<key>.pdf`; the original stored paper with embedded
  provenance.
- **Markdown path**: `<root>/<key>/<key>.md` when a complete Markdown extraction exists.
  A provider with page indices writes the anchor `<!-- page N -->` before the
  content of each PDF page N; MinerU precise also writes
  `<!-- page N continues the last text paragraph before this anchor -->` after the anchor of a
  page whose first paragraph it merged into an earlier page.
- **Page section**: The lines from the anchor of page N to the line before the next
  anchor that the plugin wrote (or the end of the file).
- **Page index**: `<root>/<key>/<key>.extraction/pages.json`, an array of
  `{"page", "first_line", "last_line"}` (1-based, inclusive), one entry for each page
  section in page order.
- **Extracted images**: The provider's image files in `<key>.extraction/`, under
  `pages-AAAA-BBBB/images/` for a MinerU chunk and `page-NNNN/` for a Mistral OCR page.
- **Extraction artifacts**: `<root>/<key>/<key>.extraction/` when the plugin wrote
  artifacts. Other paper-specific files can occur anywhere beneath the document
  directory.
- **Reader page**: The first visible page reported by EmbedPDF; 1-based.
- **Reader page count**: The count reported by the reader for display context.

## Page locator

When the page index of `<key>.md` lists the displayed page, the reader view names the
file and the first and last line of the page section.

## Page hint

An optional short text-layer snippet belongs to the displayed page number when no
page locator exists. Its only role is to help locate the corresponding passage in an
extraction.

## Extraction Metadata

- **Source kind**: `document_structure`, `ocr` or `arxiv_latex` as declared by the
  plugin contract.
- **Authoritative**: Records the plugin's source contract. It does not control
  directory access or assistant availability.
- **Completeness**: The index recognizes the published arXiv source archive or a published Markdown extraction. Running and failed outputs stay in staging.

## Assistant Session

- **Session ID**: OpenCode's stable identifier for the paper's chat.
- **Location**: The stored paper's document directory for both new and moved sessions.
- **Reader-view instruction**: Exact reader page, and either the page locator or an
  optional bounded raw-text search hint. An extraction adds no other entry.
- **Discovery**: The assistant's file and shell tools observe the current
  directory contents. A new artifact needs no session restart or source refresh.
