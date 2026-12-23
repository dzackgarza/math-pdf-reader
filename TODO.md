# TODO

## Ownership: Zotero owns bibliographic metadata

This app must not create or send BibTeX. Zotero owns how to get bibliographic information from a source.
"Send to Zotero" passes the item's PDF URL to the local write API's `import_from_url`, and nothing else.
When Zotero must understand more kinds of URL, the write API absorbs that work, not this app.
The roadmap's Decision Log records this decision (2026-09-28).

Tasks:

1. Close [zotero-local-write-api#31](https://github.com/dzackgarza/zotero-local-write-api/issues/31): `import_from_url` finds metadata for a relatively arbitrary source.
   Its methods are Zotero's web translators, page metadata (`citation_*`, Dublin Core), an identifier in the URL or the page, BibTeX the source publishes, searches of metadata services, and recognition of the PDF. OpenAlex and MathSciNet are not searched yet, because they need credentials.

## Outstanding work

State on 2026-12-23 at `a78305b`. The GitHub issues own the scope and acceptance of each item.
The order is the order of the issue tree under [#61](https://github.com/dzackgarza/math-pdf-reader/issues/61).

1. [#67](https://github.com/dzackgarza/math-pdf-reader/issues/67) (urgent): replace the handwritten MinerU client with the official SDK. A lost upload response must not cause a second submission of the same PDF. The [SDK README](https://github.com/opendatalab/MinerU-Ecosystem/blob/main/sdk/python/README.md) calls the service free, so correct the statement in `src/pdfbucket_extractors/mineru_precise.py` that a submission is a paid job.
2. [#68](https://github.com/dzackgarza/math-pdf-reader/issues/68) (urgent): move filing, sessions, deletions and the catalog from JSON files to SQLite. PDFs stay ordinary files.
3. [#59](https://github.com/dzackgarza/math-pdf-reader/issues/59): refuse a malformed gzip arXiv source, which is now accepted as TeX. Stop a late Zotero lookup from overwriting the metadata of a promoted paper.
4. [#60](https://github.com/dzackgarza/math-pdf-reader/issues/60): let a send recover when the old PDF in Zotero cannot be trashed after the new one is attached. Align the route and error tables in `specs/006-zotero-transfer/contracts/send-api.md` with the code.
5. [#64](https://github.com/dzackgarza/math-pdf-reader/issues/64): correct three page-anchor defects. Text in a paper that looks like an anchor can give the wrong page, missing pages are accepted as complete, and extracted images are dropped.
6. [#63](https://github.com/dzackgarza/math-pdf-reader/issues/63): replace the manual checks in the quickstarts of specs 001 and 007 with CI tests.
7. [#65](https://github.com/dzackgarza/math-pdf-reader/issues/65): compare the old `pdf-extraction` tool with the current extractors, absorb what is still useful, and retire it.
8. [#66](https://github.com/dzackgarza/math-pdf-reader/issues/66): give each reader tab one record and one owner.
9. [#72](https://github.com/dzackgarza/math-pdf-reader/issues/72): generate the Python models from the Zod schemas.

### CI

- [Push QC run 48950761767](https://github.com/dzackgarza/math-pdf-reader/actions/runs/48950761767) at `41c1cd9` failed in `test-assistant-live`: the assistant returned an empty answer. The cause is unknown, and no issue tracks it.

### Unfinished workflow runs

- `413737c0` ([#64](https://github.com/dzackgarza/math-pdf-reader/issues/64)): waits for its independent review.
- `6a9f7bc0` (all features): paused in implementation.
- `76f755ed` (broken assistant, hidden errors, copy): paused in implementation, although the fix `12fde7b` is on `main`.
- `ebdfe8ec` ([#63](https://github.com/dzackgarza/math-pdf-reader/issues/63)): failed because its reviews did not converge.
