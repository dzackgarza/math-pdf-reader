# Quickstart: Assistant Document Directory

## Automated focused checks

```bash
just test-prepare server
just test-file tests/server-document-directory.test.ts 'capture gives the PDF one document directory'
```

Choose the affected case by its complete literal name; each invocation has a
60-second process budget and retains its complete output. CI owns the complete
suites, builds and typechecks. At the live assistant acceptance milestone, use
`just test-assistant-live`; that separate provider-dependent scenario has a
240-second budget and is not an edit-loop check.

The checks MUST establish:

- Capture writes `<root>/<key>/<key>.pdf` and successful extraction writes its Markdown
  and artifacts into the same directory.
- A flat store migrates with identical PDF bytes and embedded provenance. Partial
  migration resumes; destination collision fails loudly.
- Indexing, annotation saves, export, rebuild and deletion continue through the new
  paths without changing keys or item-relative artifact names.
- A new OpenCode chat opens in the document directory. A chat bound to the same
  paper moves there with its session ID intact. A legacy ID with no recorded
  provenance receives no page updates. Opening the paper creates a fresh chat.

## CI acceptance

`tests/server-ai.test.ts` checks the session directory, failed text hint,
page report, and artifact discovery. `tests/server-ai-live.ts` checks that an
assistant reads the PDF with its shell and finds a new artifact in the same chat.
For enriched Markdown, open the paper, ask for a passage that requires searching
the Markdown, and compare the answer with the shell read from its directory.
For a garbled formula, display its page, check the reported page and snippet
label, then compare the answer with the PDF or structured extraction. These
answer checks still need automated assertions.

For URL import, run
`just test-file tests/server-import.test.ts "Import URL stores a PDF URL and follows an abstract page's citation_pdf_url"`.
Compare the embedded source URL and original digest with the publisher fixture and
open the returned key through its PDF and reader URLs.

In the live test the PDF-only scan has a readable catalog number and an obscured
signature. Check the answer and the reading limitation. Then check the answer against
both the Markdown passage and the accession in a separate metadata file.

For a damaged PDF, run
`just test-file tests/server-ai.test.ts 'opening a chat distinguishes a missing original from a damaged original'`.
Select the separate failed-text-hint case by its complete literal name when that
behavior changes.
A failed hint still delivers the recorded page to the chat. Missing and damaged
PDF failures produce distinct session errors.

## Replacement and enrichment

`tests/server-ai.test.ts` checks that an arXiv replacement routes page reports
to the current edition's chat and leaves the previous chat unchanged.
`tests/server-sources.test.ts` checks failed downloads, successful replacement and
repeat selection of the same version. An automated live case still needs to
compare a replacement-specific answer with the replacement PDF and check an
answer based on newly published extraction in the existing chat.

Until that case exists, use disposable captures with distinguishable passages
and a known arXiv match:

1. For a failed download, set a disposable paper's metadata to the withdrawn
   paper “Erdős Distance Problem in $\mathbb{R}^d$” by Esen Aksoy Yazici.
   Open its chat, record the session ID and ask about a passage. Select
   arXiv 2002.01248v3. Check that replacement reports
   `422 no_pdf_at_url` with HTTP 404 for its PDF URL. Reopen the chat and
   verify the earlier exchange. Navigate to another page and check that the
   same session receives it.
2. For a successful replacement, open a separate captured paper's chat.
   Replace its PDF, navigate before opening a new chat and check that the
   captured session receives no page update. Reopen the assistant at the same
   library address, verify a new session ID, ask about a passage unique to
   the arXiv edition and compare the answer with that PDF. Navigate again
   and inspect both sessions' reader-view entries.
3. Repeat selection of the same arXiv version. Check that the session ID and
   earlier arXiv answer remain.
4. With the chat open, run extraction. Ask for a passage unique to its
   published file without giving the path. Check the answer, file read and
   session ID.
