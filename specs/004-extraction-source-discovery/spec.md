# Feature Specification: Structured Extraction and Source Discovery

**Feature Branch**: `004-extraction-source-discovery`
**Created**: 2026-11-22
**Status**: Partially implemented
**Input**: Existing extraction plugins, arXiv eligibility, and source-discovery behavior

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Run an eligible extraction (Priority: P1)

The user can choose an extraction that is valid for the paper and can see its
status and result.

**Independent Test**: Run eligible and ineligible extraction choices against fixture
papers and inspect the resulting status.

**Acceptance Scenarios**:
1. **Given** a paper eligible for an extraction, **When** the user runs it, **Then**
   the result is stored with a visible status.
2. **Given** an ineligible paper, **When** the user views extraction choices, **Then**
   the ineligible provider is not offered as directly applicable.
3. **Given** an extraction failure, **When** it completes, **Then** the failure is
   explicit and no partial result is treated as authoritative.

### User Story 2 - Discover an arXiv version (Priority: P1)

The user can discover likely arXiv versions of papers whose captured URL is not
arXiv, using paper metadata and a confidence-ranked result list.

**Independent Test**: Match known papers, near matches, and papers with no match; then
promote the candidate the user chooses and verify that the arXiv PDF replaces the captured paper
under its existing key, with the filing and reading state retained.

**Acceptance Scenarios**:
1. **Given** metadata with a strong arXiv match, **When** discovery runs, **Then**
   the candidate and confidence are shown.
2. **Given** several candidates, **When** discovery runs, **Then** every candidate
   is shown, ranked by confidence, with its score and the reasons for it, including
   candidates whose metadata agrees only in part.
3. **Given** no arXiv result for the paper's metadata, **When** discovery runs,
   **Then** the application says so and offers no replacement.
4. **Given** arXiv candidates for a captured paper, **When** the user chooses one,
   **Then** that arXiv version replaces the captured PDF. The user is the arbiter of
   whether a candidate is the paper; the application never replaces a PDF without
   that choice.

### User Story 3 - Use source artifacts or true OCR (Priority: P1)

For an identified arXiv paper, the user can obtain the paper's LaTeX source. For
papers without source, the user can obtain a genuine OCR or document-structure
extraction without relying on a generic PDF text-layer dump.

**Independent Test**: Process an arXiv source fixture and compare the stored result
with expected source-backed content.

**Acceptance Scenarios**:
1. **Given** a valid arXiv source, **When** extraction completes, **Then** the
   LaTeX source itself is stored as the authoritative extraction.
2. **Given** a non-arXiv paper, **When** the user requests extraction, **Then** only
   a configured true OCR or document-structure provider is offered.
3. **Given** malformed or missing source, **When** extraction runs, **Then** the
   failure is explicit and no PDF-text substitution occurs.
4. **Given** a long PDF of which the provider extracted one chunk and refused another,
   **When** the user runs the extraction again, **Then** the provider receives only the
   refused chunk and every page of the PDF is published once, in order.
5. **Given** a provider credential that the service refuses, **When** the user runs an
   extraction, **Then** the run stops at that request and the panel names the pages and an
   authentication failure.

### User Story 4 - Enrich every captured paper (Priority: P1)

Every captured paper gets the most faithful source that exists for it, without a
user action: its arXiv LaTeX source, or else a true OCR or document-structure
extraction. The assistant then reads that source, not the PDF's text layer.

**Independent Test**: Capture an arXiv paper and a non-arXiv paper and take no further
action. Inspect each paper directory when enrichment ends.

**Acceptance Scenarios**:
1. **Given** a capture whose PDF URL names an arXiv version with usable source,
   **When** the capture completes, **Then** the app starts the arXiv-source extraction
   itself and the paper directory receives the downloaded archive and its authored files.
2. **Given** a non-arXiv capture or an arXiv version with confirmed source absence, **When** the capture completes,
   **Then** the app starts a configured true OCR or document-structure provider itself
   and the paper directory receives its Markdown.
3. **Given** a successful promotion, **When** the arXiv PDF becomes the current
   document, **Then** the app starts the arXiv-source extraction for it itself.
4. **Given** enrichment at capture fails, **When** it ends, **Then** the failure is
   visible on the item, and the captured PDF, its reader and its assistant session
   remain available.
5. **Given** an arXiv source service refusal or a malformed source archive,
   **When** enrichment ends, **Then** the failure is visible on the item and OCR
   does not start.

### Edge Cases
- A non-arXiv URL may have an arXiv version, but that is discovered provenance.
- Multiple candidates may have similar titles or authors.
- Metadata may be incomplete or contain unusual mathematical notation.
- Providers may be unavailable, time out, or return invalid output.
- The arXiv API may refuse a discovery request (HTTP 429 or 503) or be unreachable.
- The stored title may be a placeholder: a file name, a page label such as "View PDF",
  the text "None", or empty. A search with such a title cannot find the paper.
- The stored metadata may hold a title and no authors or abstract.
- Repeating promotion for the same arXiv identifier is idempotent and does not create
  another preferred representation.
- A promotion that downloads successfully but fails before publication leaves the
  captured PDF, its extraction, filing, and reading state intact.
- The promotion test environment must use a deterministic arXiv-shaped local fixture
  boundary; production validation still permits only HTTPS arXiv hosts.
- A run of the MinerU Precise provider can stop after the PDF arrived at MinerU and before
  the provider received the answer. MinerU starts the extraction when the upload completes.
- A run can stop before the PDF arrived, and the next run can start after the upload URL
  expired (24 hours).
- One chunk of a long PDF can fail after the service has finished the others.
- A service can name a wait that is longer than the time that an extraction can wait. The
  operation then ends at once with its rate-limit failure.
- arXiv may send a web page, a message or a cut file with a success status.
- A metadata lookup for the captured PDF may end after the user promoted the paper.
- Generic full-document text dumps produced by PDF text libraries are not extraction
  providers and cannot satisfy the structured-extraction requirement.

## Requirements *(mandatory)*
### Functional Requirements
- **FR-001**: Extraction choices MUST enforce source eligibility.
- **FR-002**: Extraction providers MUST be independently described commands with
  explicit input and output contracts.
- **FR-003**: Provider failures MUST be visible and MUST NOT produce authoritative
  partial results.
- **FR-004**: The application MUST search for likely arXiv matches using available
  paper metadata.
- **FR-005**: Discovery MUST return ranked candidates and confidence information.
  Search by title terms. Compare titles and abstracts by the Dice coefficient of their word sets. For titles, omit stop words and TeX commands and take the higher agreement with or without subtitles. Compare authors by the same coefficient, counting each matching name once and allowing initials, reordered names and folded accents.
  Score title and author agreement at 70% and 30%. When both abstracts are available, use 65% title, 25% authors and 10% abstract. Missing authors contribute zero in that calculation. Use title agreement alone when the capture has neither authors nor an abstract. Preserve feed order for equal scores and retain each returned version.
- **FR-006**: Discovery MUST rank every candidate found from the available metadata
  (title, authors, abstract) and MUST NOT hide a candidate for a low score. Promotion
  MUST replace the PDF only with the candidate the user chooses, and only when
  discovery offers that candidate for the paper. Source extraction MUST use the arXiv
  version that the PDF URL names.
- **FR-007**: The application MUST distinguish original provenance from discovered
  source provenance.
- **FR-008**: When arXiv supplies TeX source, download the versioned archive and
  preserve its files, paths and bytes. The source is the authoritative extraction.
  The assistant reads the authored files directly. Downloading and unpacking
  the source completes enrichment.
- **FR-009**: When arXiv confirms that a version has no TeX source, enrichment MUST place Markdown
  in the paper directory using a true OCR or document-structure
  provider, such as a configured Mistral OCR or MinerU Flash provider.
  The source command reports confirmed absence with exit code 2 for an absent
  archive, a PDF or PostScript response, or a valid archive without TeX files. Other source
  failures, including HTTP refusals, timeouts and malformed archives, MUST
  remain visible failures and MUST NOT start OCR.
  arXiv sends a source as a gzipped tar archive or as one gzipped TeX file. A reply is
  malformed when it is a damaged archive, or a single file that is empty, binary, a web
  page, or holds none of the TeX commands by which arXiv identifies a TeX file
  ([research](research.md)). The failure says so in one sentence, and an earlier
  complete source stays.
- **FR-010**: Generic full-document output from tools such as `pdftotext` or PyMuPDF
  MUST NOT be accepted, stored, selected, or described as a structured extraction.
- **FR-011**: Structured extraction MUST be stored with enough state for the
  assistant to identify it as authoritative.
- **FR-012**: Extraction providers MUST be invoked through their declared command
  contracts, and the application MUST NOT import provider SDKs or hold provider
  credentials.
- **FR-013**: A discovered arXiv alternative MUST replace
  the captured paper only after the user explicitly chooses promotion. The arXiv
  PDF becomes the current document under the same key. The old captured PDF and
  its extraction MUST leave the active store after success. Filing and reading
  state MUST remain attached to the key. The old provenance remains available
  as historical lineage embedded in the replacement PDF.
- **FR-014**: Promotion MUST commit the new PDF and its provenance as one paper
  replacement after source fetch and validation. A failure before publication MUST
  leave the captured PDF, extraction, filing, and reading state intact. The library
  MUST NOT show a partial replacement.
- **FR-015**: Recovery of the promoted paper MUST try its arXiv PDF URL first.
  Recovery of a paper before promotion remains hash-safe against its captured
  original SHA-256.
- **FR-016**: Promotion of an already-promoted identifier/version MUST be idempotent
  and MUST return the existing key and lineage.
- **FR-017**: When the arXiv API refuses a discovery request or cannot be reached,
  discovery MUST fail with an explicit upstream error that names arXiv and, when the
  API supplies it, when to retry. It MUST NOT return an empty candidate list.
  Discovery MUST keep its requests to the arXiv API at least 3 seconds apart, as the
  arXiv API terms of use require.
- **FR-018**: Discovery MUST refuse to search when the stored title is a placeholder
  (the PDF's file name, a known page label such as "View PDF", the text "None", or
  empty). The refusal MUST tell the user to set the title first.
- **FR-019**: The inspector MUST show the promoted paper's arXiv URL and the
  superseded capture URL from its historical lineage on the current item.
- **FR-020**: For every captured paper, and for the replacement PDF after every
  successful promotion (FR-013), the application MUST start enrichment without
  a user action. For an arXiv URL, it MUST run source extraction before OCR.
  It MUST run configured OCR or document-structure providers for a non-arXiv PDF
  or when the source command confirms absence under FR-009. A failed enrichment
  follows FR-003. It tries eligible OCR providers in configured order until one
  produces a complete extraction. If none qualifies or all fail, it shows the
  reason in the item's extraction panel.
- **FR-021**: The MinerU Precise provider MUST send every request to MinerU through the
  MinerU Python SDK. The provider command MUST NOT build a MinerU endpoint, header or
  response envelope itself.
- **FR-022**: The MinerU Precise provider MUST store the Submission Receipt of a chunk
  before it sends the chunk. A later run on the same PDF MUST use that batch. It MUST
  submit the chunk again in only two cases. When MinerU reports the batch as failed, or its
  result is incomplete ([page-context spec](../005-assistant-page-context/spec.md), FR-021
  and FR-022), the run reports the failure and a later run submits the chunk again, unless
  the calling program chooses a new job in the same run (FR-031). When MinerU reports that the
  batch waits for its file and the upload URL is past its stored expiry or is refused as
  expired, the same run submits it again. A batch that is not finished within the time limit is reported as still running,
  and a later run queries it again.
- **FR-023**: The MinerU Precise provider MUST repeat only the upload to the same URL,
  the batch query, the result download, and a batch creation that MinerU refused for a passing
  reason (FR-029) or that did not reach MinerU, so that no batch exists. A run MUST NOT repeat a batch creation
  whose answer was lost or was a server error. It MUST report that the outcome is unknown and that no file was
  sent. A later run creates a new batch.
- **FR-024**: The MinerU Precise provider MUST publish the joined `content_list.json` and
  `layout.json` with all their fields and whole-document page indexes, and the images of
  the result as `artifacts/images/NAME`, beside `content_list.json`. It MUST keep the complete result of each finished chunk until every chunk
  of the PDF is finished.
- **FR-025**: A failed MinerU Precise run MUST name the page range and the reason of every
  failed chunk. The output of a failed run of a provider with chunks (FR-027) MUST NOT
  contain an upload URL, a download URL or the credential.
- **FR-026**: Metadata that was looked up for one edition of a paper MUST NOT be written
  after another PDF replaced that edition. An edition is identified by its embedded
  provenance, so an annotation save keeps the edition. The lookup that the application
  starts after a capture then ends without a message in the library, whatever Zotero
  answered. A lookup that the user started answers with the reason.
- **FR-027**: The MinerU Precise and Mistral OCR providers MUST extract the chunks of a PDF
  with one shared implementation of storage, reuse, retry, progress and failure. A provider
  adds only its calls to the service, its check of a result and the kinds of its errors. A
  program can use this implementation as a Python package, without the reader.
- **FR-028**: The shared implementation MUST keep the complete answer of the service for each finished
  chunk, unchanged, until the output of the whole PDF is written. A later run on the same PDF
  bytes, provider and model MUST request only the chunks without a complete result. New,
  stored and mixed chunks MUST give the same output. A chunk that is the whole PDF MUST be
  sent with its original bytes.
- **FR-029**: Each failure MUST have one kind: rate limit, transient, empty result, refused
  credential, fatal, or unknown outcome. Only the first three are repeated. The waits are 15,
  20 and 25 seconds after a rate limit, 2, 5 and 10 after a transient failure, and 5 and 15
  after an empty result, or the wait that the service names. One operation waits at most 60
  seconds in total.
- **FR-030**: A refused credential MUST stop the run at the first refused request, and the
  message MUST say that it is an authentication failure. After any other failure, the
  providers of the reader MUST try the remaining chunks. The message of a failed command MUST contain
  the page range and the reason of each failed chunk, and the count of failed chunks when the
  PDF has more than one. It MUST NOT contain a Python traceback. It MUST say
  that a rerun extracts only the rest when a finished chunk is kept.
- **FR-031**: The calling program MUST be able to choose these values: the page ranges, the
  directory of the stored chunks, the receiver of the progress steps, a stop at the
  first failed chunk, a new job in the same run after a job that failed for a passing
  reason, the refusal of a result without text, and the total time limits of an
  upload and of a MinerU batch. The providers of the reader accept a complete result without
  text and do not choose a new job in the same run. The steps of a chunk that the receiver
  gets MUST include those at the service. For MinerU these are a batch created, which precedes
  its upload, the upload finished, each answer about the state of the batch, and the result
  downloaded. For Mistral OCR these are the upload started and finished. A step names the
  provider and the page range. It has the batch or file ID when the service has given one, the
  size of a Mistral upload, and the state of a batch with the time since its first query.
  It MUST NOT contain a credential or a signed URL.
- **FR-032**: A program MUST be able to run MinerU Flash through the package without the
  reader, for one PDF within the limits of Flash. The calling program splits a longer PDF and
  joins the text. The Flash provider of the reader does not change.


#### [Extraction activity and recovery (#89)](https://github.com/dzackgarza/math-pdf-reader/issues/89)

- **FR-033**: The Library Text column, item details and Assistant MUST reflect
  the same activity for the current PDF, including when a window joins during
  capture, promotion or a manual run. Opening a view MUST NOT start a job.
  While running, show progress and prevent another run for that paper.
- **FR-034**: The Assistant and its collapsed rail MUST leave idle and ready
  papers free of extraction notices and controls. Keep a subtle ready mark
  in Text. Keep files, sizes and compatible providers available in expandable
  item details, including after success. Keep existing files readable during
  a run and on failure. Preserve the open PDF and conversation throughout.
- **FR-035**: On failure, identify the paper in Text and the collapsed rail.
  In item details and the open Assistant, expose Retry and expandable reasons
  and alternatives. Retry repeats FR-020 for automatic failures and the chosen
  provider for manual failures. Preserve limit violations, timeout duration and
  provider diagnostics. A successful recovery MUST clear the warning across
  windows. Keep unlabelled files available and offer re-extraction with the
  reason the source could not be identified. No recovery action writes to Zotero.

## Open Questions

- Resolved by the owner: the application ranks the candidates that the available
  metadata finds; the user is the arbiter and chooses the replacement, usually from
  several candidates. No score threshold gates a candidate.

### Key Entities
- **Submission Receipt**: The MinerU batch ID, upload URL and URL expiry of one chunk of one PDF.
- **Stored Chunk Result**: The complete answer of a provider for one chunk of one PDF.
- **Extraction Job**: Requested provider operation and status.
- **Structured Extraction**: Source-backed paper text and metadata.
- **Source Candidate**: Ranked possible external version with confidence.

## Success Criteria *(mandatory)*
### Measurable Outcomes
- **SC-001**: 100% of ineligible extraction choices are rejected or hidden in
  eligibility tests.
- **SC-002**: Known arXiv matches rank in the accepted candidate set in at least 95%
  of a fixed fixture corpus of at least 20 known papers, with the result asserted by
  an automated test.
- **SC-003**: 0% of failed extraction jobs create authoritative results.
- **SC-004**: In the fixture-based UI test, extraction readiness or failure is visible
  within 10 seconds of the extraction job completing.
- **SC-005**: 100% of provider acceptance tests reject generic PDF text dumps as the
  authoritative or structured extraction.
- **SC-006**: 100% of arXiv-alternative tests offer explicit replacement of the candidate the user chooses.
  Success leaves one current paper under its existing key with the arXiv PDF,
  historical capture provenance, and retained filing and reading state. A failed
  promotion leaves the captured paper intact.
- **SC-007**: 100% of capture and promotion tests with an available source or provider
  leave a complete extraction in the paper directory with no further user action.

- **SC-008**: In 100% of the interruption tests of the MinerU Precise provider, the service
  receives one submission for each chunk whose batch can still be used.
- **SC-009**: In 100% of the tests that fail one chunk of a longer PDF, for each provider, the
  rerun requests only that chunk and publishes every page of the PDF once, in order.

## Assumptions
- The application may use paper title, authors, abstract, and provenance URL as
  discovery inputs.
- Provider credentials remain outside the application.
