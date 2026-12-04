# Validate assistant paper context

CI runs the server cases and `just test-assistant-live` through `just test-ci`.

## Acceptance scenarios

1. `tests/server-ai-live.ts` checks the assistant's shell read of the original
   PDF in `the assistant inspects the original PDF with the shell and discovers a new artifact in the same chat`.
2. The same chat receives a question after the extraction publishes Markdown.
   The test checks the passage in the shell output and its unique marker in
   the answer.
3. `tests/server-ai.test.ts` checks page reports when a text hint fails in
   `a failed text hint (a page with a multiplication sign, printed by an ASCII-only subprocess) preserves the page report and permits opening the chat`.
   The live case checks the page number, the search-hint label and the flattened
   notation `Z2`. It checks that the answer uses the `Z^2` notation from the
   published extraction.
