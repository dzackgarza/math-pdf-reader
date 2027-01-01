# Data Model: Deliberate Zotero Transfer

The schemas are in `src/contract/library.ts`. The Rust types in `server/src/contract` are
generated from them. This file maps the spec's entities onto them.

## Citation Transfer

The request is one of three HTTP routes (see [contracts/send-api.md](contracts/send-api.md)).
The durable result is the item's `ZoteroRecord` in the records database:

| Field | Meaning |
| --- | --- |
| `itemKey` | The Zotero item the send writes to; for Send PDF Only, the standalone attachment |
| `sentAt` | When the send found or made the Zotero item |
| `method` | How the write API identified the source, or `standalone_attachment` |
| `steps` | Each completed `SendStep`, recorded after Zotero answered |
| `pendingCollectionKey` | Collection returned for a standalone attachment whose name the bucket still needs. Retrying the send reads the name using this key before applying Keep offline. A PDF that replaces the attachment brings its own collection. |
| `pendingReplacement` | The two PDFs of a replacement that is not finished: `attachmentKey`, the PDF that the send attached, and `replacedKey`, the PDF that Zotero has not moved to its trash. For Send PDF Only both are standalone attachments. |

`ZoteroStatus` is derived for the library payload (`zotero_status` in `server/src/send.rs`):
`unsent`, or `sent` with `pending`, the steps still owed.

### What a record owes

The write steps and the name of the target collection are separate obligations. A standalone
attachment owes no write step after its first attach, but its send is not complete until the
collection has a name. The next Send PDF Only compares the PDFs first, and owes `pdf` until that
is complete.

| Owed | Recorded in |
| --- | --- |
| The write steps of a Zotero item | The steps that `steps` does not have; a new extraction or note adds one after a completed send |
| The comparison of the paper with Zotero's PDF before the paper leaves | `steps` loses `pdf` when the comparison starts, and gets it again when Zotero has one PDF with at least as many annotations |
| The trash of a replaced PDF, inside the `pdf` step | `pendingReplacement`; `steps` gets `pdf` when the replacement is finished |
| The name of the collection of a standalone attachment | `pendingCollectionKey` |

[ZoteroSend.tla](ZoteroSend.tla) is the machine: the calls of a send to a Zotero item and of Send PDF Only,
a refusal by Zotero at each call, the owner's changes between two sends, and the paper that
leaves the library. `just check-zotero-send CONFIG` checks one configuration of it with TLC,
and CI checks each one.

| Configuration | What it checks |
| --- | --- |
| `ZoteroSend.cfg` | The paper leaves the library only when nothing is owed and one PDF in Zotero has at least as many annotations as the paper, one PDF with the most annotations stays, at most one standalone attachment stays (two while a replacement is not finished), and what is owed ends when Zotero accepts writes again |
| `ForgetsReplacement.cfg` | A property fails when a refused trash leaves no `pendingReplacement` |
| `ForgetsHighlights.cfg` | A property fails when a send removes the paper without a comparison of the two PDFs |

The model has one step for the extraction and the notes. It leaves out that a note stops the send that finishes a Send PDF Only. For the plugin chain of Send to Zotero
and Extract it has only the time in which the owner can highlight the paper. It leaves out a write whose answer is lost, and a stop of the app during a send.

## Citation Record

The Zotero item. The bucket does not store it. The send writes `url` (the PDF URL) and
`accessDate` (the capture time, ISO 8601 UTC) on it (`set_url_and_access_date` in `server/src/zotero.rs`). A standalone
attachment has no parent item and no fields step.

## Attachment

| Kind | Step | Zotero child |
| --- | --- | --- |
| PDF | `pdf` | One PDF. It is the bucket's copy, titled "Full Text PDF", unless Zotero's PDF has as many annotations. An item that holds more than one PDF is refused, except for the two PDFs of `pendingReplacement`. |
| Extraction Markdown | `markdown` | `<ZoteroKey>_extracted.md` from `<root>/<key>/<key>.md` |
| arXiv source archive | `source` | `source.eprint`, the bytes of `<root>/<key>/<key>.extraction/source.eprint`. A paper whose extraction is an arXiv source archive sends this one, not Markdown. |
| Note | `note` | One child note for each bucket note, as HTML (`note_html` in `server/src/zotero.rs`) |
