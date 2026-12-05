# Implementation plan: assistant page context

## Design

OpenCode owns file discovery, tool choice and reading. The bucket sets the session
location and updates the displayed page number when the reader reports it. An
extraction plugin whose provider reports page indices writes `<!-- page N -->`
anchors into the Markdown; the reader view then names the line range of the
displayed page in `<key>.md`. Without an anchor for the page, a short text-layer
snippet can help locate the passage in a complete extraction. The assistant checks
the passage against a paper artifact.

## Implementation owners

- `server/src/ai.rs` owns session location, tool permissions and reader context,
  including the page locator read from `<key>.md`.
- `src/pdfbucket_extractors/mineru_precise.py` writes the page-anchored Markdown from
  the joined `content_list.json` and `layout.json`.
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
- `ai.rs` reads `<root>/<key>/<key>.md` when it builds the reader view. It finds the
  line `<!-- page N -->` and the next line of the form `<!-- page M -->`, and states
  the sentence of FR-017. A missing file or anchor gives the sentence of User Story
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
