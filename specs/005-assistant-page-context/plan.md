# Implementation plan: assistant page context

## Design

OpenCode owns file discovery, tool choice and reading. The bucket sets the session
location and updates the displayed page number when the reader reports it. An
extraction plugin whose provider reports page indices writes `<!-- page N -->`
anchors into the Markdown and the line range of each page into the page index
`pages.json`; the reader view then names the line range of the
displayed page in `<key>.md`. Without an index entry for the page, a short text-layer
snippet can help locate the passage in a complete extraction. The assistant checks
the passage against a paper artifact.

## Implementation owners

- `server/src/ai.rs` owns session location, tool permissions and reader context,
  including the page locator read from the page index.
- `src/pdfbucket_extractors/mineru_precise.py` writes the page-anchored Markdown from
  the joined `content_list.json` and `layout.json`.
- `src/pdfbucket_extractors/pages.py` writes the anchored Markdown and its page index
  for both providers.
- `src/pdfbucket_extractors/mistral_ocr.py` writes the OCR pages and their images.
- Extraction commands place their completed files through the store's existing
  extraction contract. See [source discovery](../004-extraction-source-discovery/spec.md).
- `tests/server-ai.test.ts` and `tests/server-ai-live.ts` exercise the HTTP and
  provider boundaries. The [validation guide](quickstart.md) specifies the
  required observations.

## Page-anchored extractions (revision 2026-12-05)

- `mineru_precise.py` parses each `content_list.json` entry as a typed block, keyed on
  `type`, and each `layout.json` page with its `para_blocks` and their
  `lines_deleted` flag. After the chunk join it renders the Markdown of FR-015,
  FR-016 and FR-018 from the joined lists. It no longer reads MinerU's `full.md`.
- `ai.rs` reads the page index when it builds the reader view and states the sentence
  of FR-017. A missing Markdown, index or entry gives the sentence of User Story
  2, scenario 4, then the hint of FR-005. The session instructions gain the
  sentences of FR-019.
- Tests: `tests/test_mineru_precise.py` runs the plugin against the stand-in MinerU
  API with the recorded ten-page result for `ten-page-notes.pdf` (one chunk: anchors
  and equality with `full.md`), for `long-notes.pdf` (two chunks: anchor numbering),
  with a recorded two-page excerpt of a real MinerU 3.4.4 result in which page 2
  continues the last paragraph of page 1 (`tests/fixtures/mineru-cross-page/`, PDF
  pages 14–15 of arXiv math/0007048v1), and with one result that holds a block of
  each FR-018 type and one with an unknown type.
  `tests/server-ai.test.ts` publishes an anchored `<key>.md` and checks the named
  lines and the absence of the hint, and checks the statement of scenario 4 for a
  Markdown without anchors.

## Exact pages, complete pages and images (revision 2026-12-23)

An anchor in the Markdown cannot be told from the same line in the text of a paper.
Alternatives to the page index were an escape of such lines, which changes the source
text, and an anchor with a random token, which the user cannot search for. The index
keeps the text and the anchors as they are.

- `pages.py` gains one function that takes the page numbers with their Markdown, writes
  `extraction.md` and `artifacts/pages.json`, and counts lines as it writes (FR-020).
- `mineru_precise.py` checks each chunk against its page count before it keeps the
  chunk's result (FR-021), links the Markdown to the published images, and refuses two different
  images of one name (FR-022).
- `mistral_ocr.py` asks for `include_image_base64`, checks the page indices and writes
  the decoded images.
- Tests: `tests/test_mineru_precise.py` and `tests/test_mistral_ocr.py` run each plugin
  against its stand-in API; the stand-ins return one result page for each submitted
  page. `tests/server-ai.test.ts` publishes a page index beside the Markdown.

## The life of the assistant process (revision 2026-12-24)

Linux ties the parent-death signal to the thread that created the process, not to the
app: [prctl(2), `PR_SET_PDEATHSIG`](https://man7.org/linux/man-pages/man2/PR_SET_PDEATHSIG.2const.html).
A thread of the async runtime can end while the app runs: `block_in_place` moves its
worker to a different thread, and the first thread ends after 10 idle seconds. The app
therefore creates the process from a thread of its own, which waits until the app
releases the process (FR-023). [go-runc](https://github.com/containerd/go-runc/blob/main/monitor.go)
does the same for its children, and
[Go issue 27505](https://github.com/golang/go/issues/27505) reports the same behaviour.

Rejected alternatives:

- No parent-death signal: a killed app leaves the assistant running on its port.
- No `block_in_place`: the transactional store uses it, and a later use brings the
  defect back.
- A longer keep-alive of idle threads: it only moves the time of the signal.
- A new start of the assistant after its end: the turn in progress is lost.

`tests/server-ai.test.ts` covers both halves of FR-023: a turn of 18 seconds in which an
extraction is published, and the end of the assistant with the app.
