# Validate assistant paper context

CI runs the server cases and `just test-assistant-live` through `just test-ci`.

## Acceptance scenarios

1. `tests/server-ai-live.ts` checks the assistant's shell read of the original
   PDF in `the assistant inspects the original PDF with the shell and discovers a new artifact in the same chat`.
2. The same chat receives a question after the extraction publishes Markdown.
   The test checks the passage in the shell output and its unique marker in
   the answer.
3. `tests/server-ai-page.test.ts` checks page reports when a text hint fails in
   `a failed text hint (a page with a multiplication sign, printed by an ASCII-only subprocess) preserves the page report and permits opening the chat`.
   The live case checks the page number, the search-hint label and the flattened
   notation `Z2`. It checks that the answer uses the `Z^2` notation from the
   published extraction.
4. `tests/server-ai-page.test.ts` checks the page locator in
   `the view names the lines of the displayed page, up to the next page anchor, and gives no hint`
   and `the view names the lines of the last page up to the end of the extraction`:
   an anchored `long-notes.md` gives `Lines 7-12 of long-notes.md are the extraction of page 2.`
   (the continuation marker on line 9 is not an anchor) and lines 17-19 for the last
   page, with no search hint. The lines come from `pages.json`: `a line of the paper that looks like a page anchor does not move the lines of the page`. Without an anchored extraction the view says
   `No page-anchored extraction holds page 3.` before the hint. The reader agent's
   instructions explain the anchor and the marker
   (`the assistant can discover paper artifacts with file and shell tools`).
5. `tests/test_mineru_precise.py` runs the MinerU precise plugin against a stand-in
   for MinerU's API: one anchor per `pdf_info` page, numbered over the whole PDF across
   chunks; the Markdown without anchors equals MinerU's `full.md` for the recorded
   ten-page result and for the cross-page excerpt `tests/fixtures/mineru-cross-page/`,
   where page 2 carries the continuation marker; each block type gives its FR-018
   piece; an unknown block type stops the plugin before it writes Markdown.
6. `tests/test_mineru_precise.py` and `tests/test_mistral_ocr.py` check the page index
   when the text of the paper holds a line in the form of an anchor, the refusal of a
   result that lacks a page, a content block or a named image, and the image files that
   the Markdown names.
7. `tests/server-ai-turn.test.ts` checks the life of the assistant process (FR-023):
   `the assistant finishes a turn that continues for longer than 10 seconds after the app published an extraction`
   and `the assistant ends when the app ends`.
