# Feature Specification: Assistant Paper Sources and Page Context

**Feature Branch**: `005-assistant-page-context`
**Created**: 2026-11-22
**Status**: Amended by `009-assistant-document-directory`; revised 2026-12-05 for page-anchored extractions
**Input**: Existing assistant behavior and the raw-PDF and page-context contract.
Revision input (2026-12-05): the provider reports the PDF page of every extracted block, so the
app writes the extraction Markdown with page annotations and tells the assistant deterministically
where the displayed page is, instead of hinting how to find it.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Start a session for a stored paper (Priority: P1)

The user can ask questions about every stored paper. The session opens in the paper directory. The assistant
reads the most faithful source in that directory (FR-013) with tools it chooses, including shell commands.

**Independent Test**: Ask for a sentence from a known page with valid, missing, and
invalid extractions.

**Acceptance Scenarios**:
1. **Given** a valid structured extraction, **When** a session starts, **Then** the
   assistant can discover both the original PDF and the extraction in the paper's
   document directory.
2. **Given** no valid extraction, **When** the user asks about a PDF page, **Then** the
   assistant reads the original with its tools or reports a concrete reading limitation.
3. **Given** a garbled PDF text snippet, **When** a session starts, **Then** the
   snippet is not used as a replacement for reading the paper.

### User Story 2 - Ask about the current page (Priority: P1)

The user can ask about the page currently displayed in the reader, for example
"What is the verbatim extraction for this page?". When the extraction provider
reports the PDF page of each block, the extraction Markdown carries a page anchor
before each page, and the reader view names the exact lines of the displayed page.
The assistant reads those lines; it does not search for the page. When `<key>.md`
has no anchor for the displayed page, a text-layer search hint helps the assistant
locate the passage with its own tools.

**Independent Test**: Publish a page-anchored extraction, record a displayed page,
and inspect the reader view: the named lines are the section of that page. Repeat
with an extraction that has no page anchors.

**Acceptance Scenarios**:
1. **Given** the reader displays page 16, **When** the user asks a question, **Then**
   context states page 16 exactly.
2. **Given** an authoritative extraction file exists, **When** context is built,
   **Then** the assistant works in its document directory and can search and read the
   file using its own tools.
3. **Given** the page index of `<key>.md` lists page 16, **When** context is built
   for page 16, **Then** it holds the sentence of FR-017 with the first and last line
   of the page-16 section, and it contains no text-layer search hint.
4. **Given** no `<key>.md`, or a `<key>.md` whose page index is missing or does not
   list the displayed page, **When** context is built, **Then** it holds the sentence
   `No page-anchored extraction holds page 16.` followed by the search hint of
   FR-005 or the hint failure.
5. **Given** a page-specific request, **When** context is built, **Then** the
   application locates the page only from the provider's page indices, never by
   matching PDF text.
6. **Given** a paper whose own text holds the line `<!-- page 2 -->` on page 1, **When**
   context is built for page 1 or page 2, **Then** the named lines are the section that
   the provider reported for that page.

### User Story 3 - Receive explicit failures (Priority: P1)

The user can distinguish unavailable paper context from assistant execution failure.
The assistant pane reports an execution failure without attributing it to a missing
extraction.

**Independent Test**: Trigger each failure boundary and verify the user-visible state.

**Acceptance Scenarios**:
1. **Given** missing extraction, **When** a session starts, **Then** the session
   succeeds with the original PDF as its paper source.
2. **Given** a paper has no structured extraction, **When** its session opens,
   **Then** no extraction-specific error or placeholder source is created.
3. **Given** unavailable paper context or an assistant execution failure, **When**
   the request is made, **Then** no success-shaped answer is returned.
4. **Given** a turn that continues for longer than 10 seconds, **When** the app
   publishes an extraction during the turn, **Then** the turn gives its answer (FR-023).
5. **Given** a running assistant, **When** the app ends or is killed, **Then** the
   assistant process ends (FR-023).

### User Story 4 - Read an extraction page by page (Priority: P1)

The user, or the assistant with a shell, can open the Markdown of a MinerU precise or
Mistral OCR extraction and find each PDF page by its anchor. The page index
`<key>.extraction/pages.json` gives the lines of each page. Every figure that the
provider extracted is a file that the Markdown names.

**Independent Test**: Run the MinerU precise plugin against a stand-in for MinerU's
API that returns a recorded result and check the anchors and the page sections of
the written Markdown.

**Acceptance Scenarios**:
1. **Given** the recorded ten-page MinerU result for a ten-page PDF, **When** the
   plugin writes the Markdown, **Then** the Markdown holds `<!-- page 1 -->` to
   `<!-- page 10 -->` in order, each followed by the pieces of the body blocks of that
   page (FR-018).
2. **Given** the same result, **When** each anchor line and the blank line after it are
   removed, **Then** the Markdown equals the `full.md` that MinerU returned, after
   trailing line breaks are removed from both.
3. **Given** the recorded two-page MinerU result in which page 2 begins inside the last
   paragraph of page 1, **When** the plugin writes the Markdown, **Then** the line
   `<!-- page 2 continues the last text paragraph before this anchor -->` directly
   follows the line `<!-- page 2 -->`, and page 1 has no such line.
4. **Given** a PDF that the plugin splits into chunks that start at PDF pages 1 and
   201, **When** it joins the chunk results, **Then** the anchor of the page with
   `page_idx` i in the chunk that starts at PDF page s is `<!-- page s+i -->`.
5. **Given** a result with one body block of each type of FR-018, **When** the plugin
   writes the Markdown, **Then** each block gives the piece that FR-018 states.
6. **Given** a result with a body block of a type that FR-018 does not name, **When**
   the plugin runs, **Then** it exits with an error that names the type and writes no
   Markdown.
7. **Given** a provider result that lacks a page of the submitted PDF, or a content
   block of a page, **When** the plugin runs, **Then** it exits with an error that names
   the submitted pages, and writes no Markdown. A rerun submits those pages again.
8. **Given** a result with image files, **When** the extraction is published, **Then**
   each image reference in `<key>.md` resolves to a file under `<key>.extraction/` that
   holds the bytes the provider returned for that image.

### Edge Cases
- A page snippet may contain garbled formulas or figure text.
- The reader page number may be valid while the extraction has no exact page mapping.
- An extraction may not contain page anchors (MinerU flash returns Markdown only;
  authored arXiv LaTeX has no PDF pages). The assistant then uses the exact page
  number and the hint to locate the passage itself.
- MinerU merges a paragraph that crosses a page break into one block on the page
  where it begins. The Markdown keeps that block whole under the earlier page; the
  marker line of FR-016 tells the reader that the later page continues it. MinerU
  merges across image, table, chart and code blocks, so a page can begin with a
  figure and then continue the paragraph; FR-016 covers that page too.
- The text of a paper can hold a line that has the form of a page anchor. The page
  index of FR-020 decides where each page begins, so that line changes no page.
- A page with no body block (a blank page, or a page whose only paragraph continues
  an earlier one) still has its anchor; its section may be empty.
- Generic full-document `pdftotext` or PyMuPDF output is not a structured extraction.

## Requirements *(mandatory)*
### Functional Requirements
- **FR-001**: Every stored PDF MUST support assistant sessions regardless of
  extraction state.
- **FR-002**: The paper directory MUST contain the original PDF. The assistant MUST be
  able to inspect the directory using its own tools, including the shell.
- **FR-003**: Page context MUST include the exact page number supplied by the reader.
- **FR-004**: When an authoritative extraction exists, the assistant MUST be able to
  discover, search and read it in the paper's document directory without a
  catalog of the directory's files. The page locator of FR-017 is the only
  source-specific entry of the page context.
- **FR-005**: When the page index of FR-020 does not list the displayed page, the page context
  holds the first 500 characters of the page's text layer, labeled
  `PDF text search hint only (not authoritative source text):`, or, when the text
  layer cannot be read, `Page search hint unavailable:` and the error. When
  the page index lists the page, the page context holds no hint.
- **FR-006**: The hint MUST NOT be presented as source text or used in place of
  reading the paper.
- **FR-007**: The application MUST NOT map pages to extraction locations by matching
  PDF text. It maps a page to extraction lines only through the page index of
  FR-020, which the extraction plugin wrote from the provider's page indices.
- **FR-008**: Extraction absence MUST leave assistant availability unchanged.
- **FR-009**: Assistant context endpoints MUST NOT return full-document PDF text as
  the paper source.
- **FR-010**: Full-document output from `pdftotext`, PyMuPDF, or equivalent PDF text
  libraries MUST NOT be treated as an authoritative structured extraction.
- **FR-011**: The assistant MUST be given the exact reader page number even when no
  authoritative extraction exists.
- **FR-012**: The assistant's read permissions MUST include the stored raw PDF.
- **FR-013**: The session instructions MUST tell the assistant to read the most
  faithful source in the paper directory, in this order: the authored arXiv LaTeX files;
  structured Markdown from an OCR or document-structure provider; the pages of the
  PDF, when no complete extraction exists.
- **FR-014**: Text-layer output from `pdftotext`, PyMuPDF or equivalent PDF text
  libraries MUST NOT be a reading source, including for a paper that has no
  extraction. To read a PDF page, the assistant reads the page itself with its tools
  (for example, it renders the page with `pdftoppm` and reads the image or its OCR). The session instructions
  MUST limit text-layer output to locating a passage.
- **FR-015**: An extraction plugin whose provider reports the PDF page of each block
  MUST write its Markdown with the anchor line `<!-- page N -->` before the content
  of each PDF page N (1-based, numbered over the whole PDF), in page order. Mistral
  OCR already writes these anchors from the index of each OCR page. MinerU precise
  writes one anchor for each page that its joined `layout.json` lists in `pdf_info`,
  in that order, with N = `page_idx` + 1; after the chunk join, `page_idx` counts
  over the whole PDF. Anchor N heads the body blocks whose `content_list.json`
  `page_idx` is N-1. MinerU precise writes no other heading; the chunk headers
  `<!-- pages a-b -->` are gone.
- **FR-016**: MinerU precise writes the line
  `<!-- page N continues the last text paragraph before this anchor -->` directly
  after the anchor of page N when, among the `para_blocks` of page N in
  `layout.json`, the first block whose type is not `image`, `table`, `chart` or
  `code` carries `lines_deleted: true`. MinerU sets that flag on a block whose lines
  it moves into an earlier `text`, `ref_text` or `list` block, on the same page or an
  earlier one, and it merges across image, table, chart and code blocks only. The
  first block of a page that is not `image`, `table`, `chart` or `code` has no
  earlier text block on its own page, so its flag means a merge into an earlier
  page (MinerU 3.4.4,
  `mineru/backend/utils/para_block_utils.py`: `TEXT_MERGE_TRANSPARENT_TYPES`,
  `_merge_text_block`, `_merge_ref_text_list_block`).
- **FR-017**: When `<key>.md` exists and its page index (FR-020) lists the displayed
  page N, the page context MUST hold the sentence
  `Lines A-B of <key>.md are the extraction of page N.`, where A and B are the
  `first_line` and `last_line` of that entry. The application MUST NOT derive A or B
  from the text of the Markdown.
- **FR-018**: For each page of the joined `layout.json`, the first
  `len(para_blocks)` entries with that `page_idx` in the joined `content_list.json`
  are its body blocks, in order; the remaining entries are its discarded blocks
  (`header`, `footer`, `page_number`, `aside_text`, `page_footnote`), which the
  Markdown leaves out, as MinerU's `full.md` does. A body block becomes one piece:
  - `text` with `text_level` L: L `#` characters, a space, then `text`;
  - `text` without `text_level`, `ref_text`, `phonetic`, `equation`: `text`;
  - `list`: each entry of `list_items` followed by two spaces and a line break;
  - `image`: the lines `![](P)` (when `img_path` is not empty; P is the published path of
    FR-022), `content`
    (when not empty), each entry of `image_caption`, each entry of `image_footnote`;
  - `chart`: the same, with `chart_caption` and `chart_footnote`;
  - `table`: the lines of each entry of `table_caption`, then `table_body` (or
    `![](P)` when `table_body` is missing or empty), then each entry of
    `table_footnote`;
  - `code`: the lines of each entry of `code_caption`, then `code_body`.

  The lines of a piece are joined with one line break. A piece is stripped of
  surrounding whitespace, and an empty piece is left out. The anchor, the marker
  line of FR-016 and the pieces are joined with one blank line between each two,
  and the file ends with one line break. A body block of any other type stops the
  plugin with an error that names the type. For text, title, equation, reference
  and phonetic blocks, and for list blocks without a blank item (`content_list.json`
  drops a blank list item; `full.md` writes it as a line of two spaces), these pieces are
  the strings that MinerU's `full.md`
  holds for the same blocks (MinerU 3.4.4,
  `mineru/backend/vlm/vlm_middle_json_mkcontent.py`, `mk_blocks_to_markdown` and
  `make_blocks_to_content_list` render both from `merge_para_with_text`); image,
  chart, table and code pieces follow the rule above, not MinerU's HTML layout.
- **FR-019**: The session instructions MUST state that the reader-view entry names the
  lines of the displayed page when the page index lists it, that the line
  `<!-- page N -->` begins the extraction of PDF page N, that `pages.json` in the
  extraction directory gives the lines of every page and decides when the paper's own
  text holds such a line, and that the marker line of
  FR-016 means that the page continues the last text paragraph before its anchor.
- **FR-020**: A plugin that writes page anchors MUST write the page index
  `artifacts/pages.json`, published as `<key>.extraction/pages.json`: a JSON array with
  one object `{"page": N, "first_line": A, "last_line": B}` for each anchor that the
  plugin wrote, in page order. A is the 1-based line number of the anchor of page N. B
  is the number of the last line before the next anchor that the plugin wrote, or of the
  last line of the file. Lines end with a line feed. The plugin counts the lines as it
  writes them and never searches the Markdown for anchors.
- **FR-021**: A plugin whose provider reports page indices MUST accept a provider result
  only when it covers every submitted page. For a submitted PDF of n pages, the page
  indices of the result (`pdf_info[].page_idx` for MinerU precise, `pages[].index` for
  Mistral OCR) MUST be 0 to n-1, each once, in order. For MinerU precise, each
  `content_list.json` entry MUST name one of these pages, and each page MUST have at
  least `len(para_blocks)` entries, because FR-018 reads that many body blocks. Any
  other result fails the extraction with an error that names the submitted pages; no
  output is published. MinerU precise forgets the rejected result, so a rerun submits
  those pages again. A page without body blocks is covered.
- **FR-022**: A plugin whose provider returns image files MUST write each of them, with
  unchanged bytes, under `artifacts/images/`: `<name>` for MinerU precise, whose names
  are digests, and `page-NNNN/<name>` for Mistral OCR page N (four digits
  at least, padded with zeros), whose names can repeat on another page. The published path in the Markdown is
  `<key>.extraction/` followed by the path under `artifacts/`, percent-encoded where a
  URL needs it, so that it resolves from the directory of `<key>.md`. The plugin asks
  Mistral OCR for the image data. An image that the result names without a file, or with
  an empty one, fails the extraction as in FR-021. Two MinerU chunks with different
  images of one name fail the extraction.
- **FR-023**: The assistant process MUST run until the app ends or replaces it, and MUST
  end when the app ends, also when the app is killed. The app starts the process with the
  parent-death signal, which Linux sends when the thread that created the process ends
  (prctl(2), `PR_SET_PDEATHSIG`). The app MUST therefore create the process from a
  thread that it keeps for as long as it holds the process, not from a thread of the
  async runtime, which can end while the app runs.

### Key Entities
- **Assistant Session**: User question, original PDF, optional extraction, and
  context state.
- **Page Context**: The text of the session's `reader-view` entry and of
  `GET /api/ai/view/{key}`: the exact displayed page, then either the sentence of
  FR-017 or the sentence of User Story 2, scenario 4, with the hint of FR-005.
- **Page anchor**: The line `<!-- page N -->` that the plugin writes before the
  extraction of PDF page N.
- **Page index**: `<key>.extraction/pages.json` (FR-020); the lines of each page of
  `<key>.md`.
- **Authoritative Extraction**: A complete extraction that its provider contract marks
  authoritative. It is the assistant's reading source when it exists; the original PDF
  stays beside it as the check. The assistant reads authored LaTeX directly for arXiv source and reads the provider’s Markdown for OCR.

## Success Criteria *(mandatory)*
### Measurable Outcomes
- **SC-001**: 100% of valid-session tests identify the original PDF and any available
  authoritative extraction.
- **SC-002**: 100% of page-context tests include the exact reader page number.
- **SC-003**: 100% of missing-extraction session tests succeed, identify the raw PDF,
  and allow the assistant to inspect it with its tools.
- **SC-004**: 0% of tests use naively extracted PDF text as authoritative structured
  content.
- **SC-005**: 100% of assistant execution failures produce a distinct explicit error.
- **SC-006**: 100% of enrichment tests leave the extraction discoverable in the same
  document directory without adding a file catalog to page context.
- **SC-007**: For 100% of page-context tests with a page-anchored `<key>.md`, the
  named lines are exactly the section of the displayed page, and the context holds no
  search hint, also when the text of the paper holds a line in the form of an anchor.
- **SC-008**: For 100% of the plugin tests of MinerU precise and Mistral OCR that
  succeed, every page of the submitted PDF has exactly one entry in the page index, in page order, numbered
  over the whole PDF.
- **SC-009**: 0% of plugin tests with a result that lacks a page, a content block of
  a page or a named image publish output.
- **SC-010**: For 100% of plugin tests with images, every image reference in the
  Markdown resolves to a published file with the provider's bytes.

## Assumptions
- The reader already knows the exact displayed page number.
- If the configured assistant cannot read the PDF directly, it must report the
  limitation when no usable enrichment exists. A page hint cannot supply the answer.
- The assistant can search or navigate an available authoritative extraction itself.
- A page hint is optional and subordinate to the original PDF and any extraction.
- MinerU flash keeps its Markdown without anchors: its vendor command returns
  Markdown only, with no page index.
- An extraction published without a page index keeps its files until its next
  extraction run; the reader view reports that no page-anchored extraction
  holds the page.

## Clarifications

### Session 2026-12-05 (coverage scan, answered from evidence)

- Functional scope: page anchors come from provider page indices (MinerU precise
  `page_idx`, Mistral OCR page index). Providers without page indices are unchanged.
- Data model: both providers write the anchor `<!-- page N -->` and one page index
  format, so one locator serves both.
- Interaction: the reader view is text in the assistant's session instructions and
  in `GET /api/ai/view/{key}`; this revision adds no screen.
- Non-functional: no timing, retry or scale requirement.
- Integration: MinerU's `content_list.json` and `layout.json` stay as artifacts; the
  chunk join changes only `page_idx`.
- Edge cases: cross-page paragraphs (FR-016), pages without body blocks, PDFs in
  chunks (User Story 4), Markdown without anchors (User Story 2, scenario 4).
- Terminology: "page" is the 1-based PDF page index that the reader reports, never
  the number printed on the page.
