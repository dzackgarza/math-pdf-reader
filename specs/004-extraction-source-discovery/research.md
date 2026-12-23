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
