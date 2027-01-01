# Feature Specification: Deliberate Zotero Transfer

**Feature Branch**: `006-zotero-transfer`
**Created**: 2026-11-22
**Status**: Draft
**Input**: Existing explicit citation-store transfer behavior

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send a paper deliberately (Priority: P1)

The user can choose to send a paper to Zotero, with or without extraction output,
without capture or reading causing an implicit citation write.

**Independent Test**: Capture, read, extract, and organize a paper without sending it,
then send it explicitly and inspect the citation record.

**Acceptance Scenarios**:
1. **Given** a captured paper, **When** the user does not choose send, **Then** no
   citation-store record is created.
2. **Given** a selected citation collection, **When** the user sends the paper,
   **Then** the citation and requested attachment are created.
3. **Given** an extraction result, **When** the user chooses send-and-extract,
   **Then** the requested extraction output accompanies the transfer.
4. **Given** a paper, **When** the user chooses Send PDF Only, **Then** a standalone
   PDF attachment is transferred without an extraction requirement.
5. **Given** a paper without an extraction, **When** the user chooses Send to Zotero
   and Extract, **Then** the app sends the PDF before running the configured plugin
   chain. When a plugin succeeds, the same Zotero citation contains both the PDF
   and the source archive or Markdown that plugin produced.

### User Story 2 - Handle transfer failure (Priority: P1)

The user can see why a transfer failed and continue using the local paper.

**Independent Test**: Disable the citation-store service and attempt a transfer.

**Acceptance Scenarios**:
1. **Given** the citation store is unavailable, **When** the user sends a paper,
   **Then** the failure is visible and the local record remains intact.
2. **Given** Zotero created the citation but the PDF attachment failed, **When** the
   user retries after attachment service resumes, **Then** Zotero contains the
   original citation with exactly one PDF child and no duplicate citation.
3. **Given** the PDF transfer succeeded, **When** every plugin in the extraction
   chain fails, **Then** the user sees that extraction failed. The Zotero citation
   retains its PDF and has no generated Markdown attachment.
4. **Given** a send attached the paper's PDF beside an older PDF of the same citation, and
   Zotero refused to move the older one to its trash, **When** the user sends again after
   Zotero accepts writes, **Then** the citation has exactly one PDF, the copy with more
   annotations, and no duplicate citation. The paper stayed readable in the library until
   then.
5. **Given** Zotero has the paper's PDF and refused a later part of the send (the Markdown, the
   source archive or a note), and the user then highlights the paper, **When** the user sends
   again and the paper leaves the library, **Then** the citation has one PDF with the
   highlights, the refused part once, and no duplicate citation. Without new annotations the
   second send attaches no PDF.
6. **Given** Send PDF Only attached the PDF and could not read the name of its collection, and
   the user then highlights the paper, **When** the user chooses Send PDF Only again, **Then**
   Zotero has one standalone PDF, with the highlights, and only then does the paper leave the
   library. An extraction that finished between the two sends does not stop the second one.
   A note that the user added between them does: the second send names the note and changes
   nothing, and the paper stays in the library with it until the user removes the note.
7. **Given** Send to Zotero and Extract runs its plugins, **When** the user highlights the
   paper before they end, **Then** the PDF in Zotero has the highlight when the paper leaves
   the library, also when every plugin fails.

### User Story 3 - Use the user's connector (Priority: P2)

The user can open a reader page with citation metadata and deliberately invoke their
own connector action.

**Independent Test**: Open a reader page in a browser and invoke the connector.

**Acceptance Scenarios**:
1. **Given** a reader page, **When** the user invokes the connector, **Then** the
   page exposes the paper's citation metadata.
2. **Given** no connector action, **When** the user reads or organizes a paper,
   **Then** no citation-store write occurs.

### Edge Cases
- A selected collection may be unavailable.
- The citation store may reject a duplicate or incomplete record.
- Attachment transfer may fail after citation creation.
- A citation may hold several PDFs that no send of the app left there. The send refuses it
  and changes none of them. When such a PDF is beside the two of an unfinished replacement,
  the send finishes that replacement, then refuses the item and leaves the other PDF.
- The app compares two PDFs by the number of their annotations. When the paper does not have more
  than Zotero's PDF, Zotero's PDF stays. So a change of the paper that keeps the number equal does
  not reach Zotero: the user deletes one highlight and adds another, changes the text of an
  annotation, or adds one highlight in Zotero and one in the paper.
- Send PDF Only sends no notes, because a standalone attachment cannot hold one. So each Send PDF
  Only refuses a paper that has a note when the send starts, also when it finishes an earlier one.
- The user may move or delete a standalone PDF in Zotero before Send PDF Only finishes. A PDF
  that replaces it, or that the send attaches because Zotero has none, goes to the collection
  that is selected in Zotero at that send.
- A user may choose the reader URL and their browser connector instead of the
  in-app send action.

## Requirements *(mandatory)*
### Functional Requirements
- **FR-001**: Citation-store writes MUST require an explicit user action.
- **FR-002**: Capture, extraction, reading, and library operations MUST NOT write to
  the citation store implicitly.
- **FR-003**: Send to Zotero MUST transfer the citation and PDF. Send to Zotero
  and Extract MUST also attach the existing arXiv source archive or provider Markdown, or, if no extraction exists, run
  the configured plugin chain after the send and attach its first successful result.
- **FR-004**: The send action MUST support Send PDF Only without requiring an
  extraction.
- **FR-005**: The user MUST be able to target the citation store's selected
  collection when collection selection is available.
- **FR-006**: Transfer failures MUST be visible and MUST preserve the local paper.
- **FR-007**: Reader pages MUST expose citation metadata for an explicit connector
  action.
- **FR-008**: A send MUST remove the paper from the library only when Zotero's PDF has at
  least as many annotations as the paper has at that time. The first Send PDF Only of a paper sends
  the PDF as it is at the attach.

### Key Entities
- **Citation Transfer**: Explicit request and result.
- **Citation Record**: External bibliographic record.
- **Attachment**: Paper or extraction sent with the record.

## Success Criteria *(mandatory)*
### Measurable Outcomes
- **SC-001**: 0% of capture, extraction, reading, and organization tests create
  implicit citation-store writes.
- **SC-002**: For every successful Send to Zotero, the destination citation has the
  paper's PDF. For every successful extraction in Send to Zotero and Extract, that
  citation also has the corresponding source archive or Markdown attachment.
- **SC-003**: 100% of failed transfer tests preserve the local paper and show the
  failure.
- **SC-004**: In 100% of the tests that add a highlight between a refused send and the send that
  removes the paper, Zotero has one PDF of the paper, and that PDF has the highlight.
- **SC-005**: 100% of Send PDF Only tests create a standalone PDF attachment without
  requiring extraction.

## Assumptions
- Zotero remains the citation system of record.
- Local Math PDF Reader state remains available regardless of external transfer state.
- Connector actions are initiated by the user.
