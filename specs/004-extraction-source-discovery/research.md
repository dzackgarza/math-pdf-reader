# Research: Structured Extraction and Source Discovery

## Decision: Keep extraction providers as external manifest commands

**Rationale**: The repository already models providers as commands with JSON manifests.
Keeping that boundary prevents provider SDKs and credentials from entering the desktop app
and lets eligibility be checked before a job starts.

**Alternatives considered**: Importing the MinerU and Mistral SDKs into the server or the
desktop app was rejected by the constitution and would couple the app to provider
credentials and release cycles. A provider command is a separate process, so it can use
the SDK of its provider.

## Decision: Use the MinerU Python SDK, and store a receipt before the upload

**Rationale**: MinerU publishes a Python client for the batch protocol
([SDK source](https://github.com/opendatalab/MinerU-Ecosystem/tree/cd712f6d59df354890f9af8e23ffa7d51ce8134c/sdk/python)).
A second client in this repository repeats its work. The provider command keeps what is
specific to this product: chunks, receipts, time limits, failure text and the joined output.

`MinerU.submit()` creates the batch, uploads the file, and only then returns the batch ID
([`client.py` L407-L429](https://github.com/opendatalab/MinerU-Ecosystem/blob/cd712f6d59df354890f9af8e23ffa7d51ce8134c/sdk/python/src/mineru/client.py#L407-L429)).
[MinerU starts the extraction when the upload completes](https://mineru.net/doc/docs/index_en/#batch-file-upload-extract).
A process that stops between the upload and the return has started an extraction that it
cannot name. The [`dzackgarza/MinerU-Ecosystem`](https://github.com/dzackgarza/MinerU-Ecosystem)
fork therefore makes the two steps of `submit()` public: `create_upload_batch` returns the
batch ID and the upload URLs, and `upload_file` sends one file. `submit()` calls them.

The order create, store, send, query is that of resumable uploads:
[tus](https://github.com/tus/tus-resumable-upload-protocol/blob/main/protocol.md) and
[Google Cloud Storage](https://docs.cloud.google.com/storage/docs/resumable-uploads) return the
upload address before any byte is sent. After a refusal of the stored address,
[tus-js-client](https://github.com/tus/tus-js-client/blob/main/lib/upload.ts) creates a new
upload in the same run. The provider does the same for an expired URL, because the
`waiting-file` state proves that no extraction started.

The service is free
([SDK README](https://github.com/opendatalab/MinerU-Ecosystem/blob/cd712f6d59df354890f9af8e23ffa7d51ce8134c/sdk/python/README.md)).
A second submission repeats work that MinerU already does and uses the daily quota of
[2,000 priority pages](https://mineru.net/doc/docs/index_en/).

**Alternatives considered**: Storing the ID that `submit()` returns keeps the gap. MinerU
documents no query by `data_id` and no idempotence of it, so a lost batch cannot be found.
Calls to private SDK methods from the provider command would build the endpoint and the
payload here again. A copy of the SDK in this repository would make the whole client local
source.

## Decision: One chunk extraction for MinerU Precise and Mistral OCR

**Rationale**: The two providers split a long PDF at different limits, but the user sees the same
operation. The MinerU command kept finished chunks and named the pages of a failure. The
Mistral command lost the finished chunks and ended with an SDK traceback. The owner's Zotero
library commands need the same sequence with other limits and another policy after a failure
([zotero-library#20](https://github.com/dzackgarza/zotero-library/issues/20)). One function
serves the three callers; the differences are its arguments.

The behaviour has precedents. [curl `--retry`](https://curl.se/docs/manpage.html#--retry) repeats
only passing failures, obeys `Retry-After` and has a total limit. [rsync
`--partial`](https://download.samba.org/pub/rsync/rsync.1#opt--partial) keeps what arrived for the
next run. [GNU make `-k`](https://www.gnu.org/software/make/manual/html_node/Errors.html) lets the
caller choose between a stop and the remaining work. [RFC
9110](https://www.rfc-editor.org/rfc/rfc9110#section-15.5.2) defines 401 as a missing or invalid
credential, which a repetition cannot correct.

A lost answer to a MinerU batch creation, or a server error, does not tell whether a batch exists, so it is not
repeated. A refusal, for example a rate limit, says that none exists, so it is.

**Alternatives considered**: A copy of the MinerU sequence in the Mistral command gives two
implementations of one operation. A queue with submit, poll and status commands repeats the
scheduler that the server already has. The retry of the Mistral SDK repeats inside one call and cannot report
its waits or keep a chunk.

## Research: the earlier standalone extractor against the current providers

Issue [#65](https://github.com/dzackgarza/math-pdf-reader/issues/65) asks which parts of the
earlier extractor (`dzackgarza/pdf-extraction`, revision d6663de5) the reader lacks. The comparison used its code, its
published artifacts and the recorded provider results in this repository. No provider was called.

**Method for the output.** The artifact is a real 12-page chapter with mathematics, lists and
figures, extracted by the MinerU pipeline 2.7.6: 153 text blocks, 24 equations, 3 images and
30 discarded blocks. Its content list and its middle JSON (the `layout.json` of the current service)
went through the current page assembly. The old image blocks have no `content` field, so the
comparison added an empty one; the current model stays strict. The document is not ours to
publish, so the tests use the fixtures of this repository.

**Result.** The Markdown has the same non-blank lines, in the same order, except for two differences.
The three image links name the published files. Pages 5, 7 and 10 have a line that says that they
continue a paragraph. With the pages stored as two chunks (1-5 and 6-12), the joined content
list, layout and Markdown are equal to those of one chunk, and each block keeps every field.

| Capability | Earlier extractor | Current providers | Decision |
|---|---|---|---|
| Mathematics and structure | LaTeX of the provider, unchanged | The same | Current |
| Page anchors | None in the published books | An anchor for each page and `pages.json` | Current |
| Provenance | Name of the input file | PDF with embedded URL, time and SHA-256; SHA-256 of each output | Current |
| Merge of parts | Joins Markdown files by name; does not join JSON | Shifts page indexes of all artifacts and refuses a missing page | Current |
| Raw Mistral answer | Written beside the Markdown | Lost after a failure | Kept until the output is written (FR-028) |
| Rerun after a failed part | State files of a job | MinerU only | Both providers (FR-027, FR-028) |
| Selection of pages, table format | Options of the Mistral command | No caller asks for them | Not taken |
| Kaggle jobs and notebooks | Submit, poll, status, refresh, download | The server runs one job | Not taken |
| List of suspected OCR errors | A model reads the Markdown without the PDF page and writes "wrong" and "right" pairs to a separate file | None | Not taken |

The list of suspected errors never changed the Markdown. The two published lists have another
format than the command writes, so their origin is unknown. The list for Ahlfors has about 80
entries: many repair a word or a symbol, some give no correction, and some rebuild a lost
sentence, for example "Poalsnratal unins y peal nalys.", without a stated source. No current consumer reads
such a list. A correct reading comes from the PDF page, and the assistant is told to render
and read that page when a conversion lost information.

**Limits.** The comparison covers one document from an earlier MinerU version. It says nothing about the
recognition quality of the current services. The published books and lists stay readable in the
archived repository.

## Decision: Treat arXiv LaTeX as a source-backed replacement target

**Rationale**: An arXiv version of the paper provides a stronger extraction path than a generic
PDF text layer. Promotion is an explicit replacement action: the arXiv PDF becomes
the paper's current document and its LaTeX source can become authoritative.

**Alternatives considered**: Adding the arXiv PDF as an ordinary mirror was rejected because
ordinary recovery requires the original SHA-256 and would reject changed arXiv bytes.
Replacing only the PDF bytes was rejected because it would leave the old extraction
paired with a new source and lose the captured provenance.

## Decision: Replace the captured paper under its stable key

**Rationale**: The user chose to replace the captured paper. An atomic directory
exchange installs the arXiv PDF under the same key, keeps filing and reading state,
and removes the old PDF and extraction from the active store. The new PDF embeds
its arXiv provenance and the captured provenance as historical lineage.

**Alternatives considered**: A second active item would keep the superseded capture
in the library. Replacing only the PDF would strand an extraction from the old source.
The old PDF remains intact when validation, fetch, or publication fails.

## Decision: Identify a single source file by arXiv's own TeX marks

**Rationale**: arXiv documents a source as "either a gzipped TeX file, or a gzipped tar file"
([view help](https://info.arxiv.org/help/view.html)). The file has no name or type, so its
content decides. arXiv's classifier
([file_type.py](https://github.com/arXiv/arxiv-filemanager/blob/dfb71a40125324b1c1f4eb865c84cd9d2e512e6c/filemanager/process/check/file_type.py))
reads the content for a fixed set of TeX commands and tells HTML and PostScript apart from
TeX. The source command uses those marks. A file with none of them, or with a NUL byte, is
not TeX.

**Alternatives considered**: A list of known bad replies accepts the next unknown one.
Compilation needs a TeX installation and fails for old papers with valid source.

## Decision: Compare the edition before metadata is written

**Rationale**: A Zotero lookup can last longer than a promotion. The store compares the
provenance for which the metadata was looked up with the current one, under the lock that
the replacement also takes, as it does when it publishes an extraction. This is the
conditional write of [RFC 9110, 13.1.1](https://www.rfc-editor.org/rfc/rfc9110#section-13.1.1),
with the edition as validator.

**Alternatives considered**: The SHA-256 of the file changes with each annotation save, so
it would discard valid metadata. Cancelling the lookup at promotion still leaves the time
between its answer and its write.

## Decision: Require server-side validation of promotion candidates

**Rationale**: The browser is not trusted to preserve the search response. The server must
recheck that its own discovery offers the candidate, the arXiv host/path, candidate identifier, and fetched PDF
before creating the promoted representation.

**Alternatives considered**: Trusting the posted candidate or accepting arbitrary URLs would
turn the promotion endpoint into an unrestricted import path and bypass source eligibility.

## Decision: Test the user-visible API boundary with real fixtures

**Rationale**: Source promotion changes storage, provenance, filing, and extraction
eligibility together. Tests must inspect the library payload and embedded provenance after
the transition, not only helper return values or HTTP status codes.

**Alternatives considered**: Unit-only scoring tests and synthetic provider/desktop mocks do
not prove the required replacement workflow.
