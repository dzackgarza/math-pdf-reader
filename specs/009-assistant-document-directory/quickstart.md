# Quickstart: Assistant Document Directory

## Automated focused checks

```bash
just test-prepare server
just test-file tests/server-document-directory.test.ts 'capture gives the PDF one document directory'
```

Choose the affected case by its complete literal name; each invocation has a
60-second process budget and retains its complete output. CI owns the complete
suites, builds and typechecks. CI invokes `just test-assistant-live` with a
240-second process budget for the provider-dependent scenario.

The checks MUST establish:

- Capture writes `<root>/<key>/<key>.pdf`. An arXiv extraction places the source
  archive and authored files in that paper directory; an OCR or document-structure
  extraction places its Markdown there.
- A flat store migrates with identical PDF bytes and embedded provenance. Partial
  migration resumes; destination collision fails loudly.
- Indexing, annotation saves, export, rebuild and deletion continue through the new
  paths without changing keys or item-relative artifact names.
- A new OpenCode chat opens in the document directory. A chat bound to the same
  paper moves there with its session ID intact. A legacy ID with no recorded
  provenance receives no page updates. Opening the paper creates a fresh chat.

## CI acceptance

`tests/server-ai-*.test.ts` checks the session directory, failed text hint,
page report, and artifact discovery. `tests/server-ai-live.ts` checks a
completed shell read of the original PDF and discovery of a new artifact in the same chat.
The live case checks the page number and search-hint label, then compares the
shell output and answer with a passage published by the extraction endpoint.
The passage contains the lattice notation and a unique verification value.

For URL import, run
`just test-file tests/server-import.test.ts "Import URL stores a PDF URL and follows an abstract page's citation_pdf_url"`.
Compare the embedded source URL and original digest with the publisher fixture and
open the returned key through its PDF and reader URLs.

In the live test the PDF-only scan has a readable catalog number and an obscured
signature. Check the answer and the reading limitation. Then check the answer against
both the Markdown passage and the accession in a separate metadata file.

For a damaged PDF, run
`just test-file tests/server-ai-page.test.ts 'opening a chat distinguishes a missing original from a damaged original'`.
Select the separate failed-text-hint case by its complete literal name when that
behavior changes.
A failed hint still delivers the recorded page to the chat. Missing and damaged
PDF failures produce distinct session errors.

## Replacement and enrichment

`tests/server-ai-editions.test.ts` checks that an arXiv replacement routes page reports
to the current edition's chat and leaves the previous chat unchanged.
`tests/server-promotion-failures.test.ts` checks failed downloads.
`tests/server-replacement.test.ts` checks successful replacement and repeat
selection of the same version. `tests/server-ai-live.ts` checks that a failed
replacement keeps the original chat session URL. A successful replacement
gives the current PDF a new session URL; the assistant reads that PDF and answers
with its new catalog number. Repeating the replacement keeps the new session URL.
The failed response has `no_pdf_at_url` and reports the publisher's HTTP 404.
After that failure, the original chat retains its earlier extraction answer.
After repeat selection, the new chat retains its earlier replacement answer.
Earlier in the same live case, extraction publishes Markdown after the chat opens.
The assistant reads it with its shell and answers with its lattice notation,
unique verification value and an accession from a separate metadata file.
