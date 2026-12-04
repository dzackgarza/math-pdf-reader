# Validate assistant paper context

CI runs the server cases through `just test-ci`. The provider-dependent live
case runs through `just test-assistant-live`.

## Acceptance scenarios

1. `tests/server-ai-live.ts` checks the assistant's shell read of the original
   PDF in `the assistant inspects the original PDF with the shell and discovers a new artifact in the same chat`.
2. The same live case checks that the open chat reads a new artifact. To check
   enriched Markdown, open an enriched paper and ask for a passage that requires
   searching the Markdown. Observe a shell command from the paper directory
   and compare the answer with the passage read there.
3. `tests/server-ai.test.ts` checks page reports when a text hint fails in
   `a failed text hint (a page with a multiplication sign, printed by an ASCII-only subprocess) preserves the page report and permits opening the chat`.
   To check the answer, display a page whose text layer garbles a formula.
   Check the reported page number and the label on any snippet. Ask about the
   formula and compare the answer with the PDF or structured extraction.
