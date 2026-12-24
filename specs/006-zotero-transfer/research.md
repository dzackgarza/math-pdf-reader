# Research: Deliberate Zotero Transfer

## Selected collection for Send to Zotero (FR-005)

- **Decision**: Read Zotero's selected collection with the addon's `get_selected_collection`
  operation, then pass its key in `import_from_url`'s `collection_keys`. When the selected
  row is not a collection, use the library root. File an existing item that the import finds
  in the same collection.
- **Rationale**: The addon has both operations (addon repository `src/import-from-url.ts`
  `handleImportFromUrl`, `src/collections.ts` `handleGetSelectedCollection`). The AGENTS.md
  mockup table names Zotero's selected collection as the library target. `send.rs` sends
  neither field now, so the addon's `saveTarget` gets no collection IDs and the new item goes
  to the library root. Send PDF Only already lands in the selected collection
  (`placeStandalone` in the addon's `src/attach.ts`).
- **Alternatives considered**: A collection picker in the bucket. The spec names the citation
  store's own selection, and the mockup table puts no Zotero section in settings.
- **No collection selected**: AGENTS.md (mockup table, settings row) fixes the library target
  as Zotero's selected collection, and My Library is that selection. So the item goes to the
  library root, as Send PDF Only does, and the send names that target in its answer (T031).

## Proof boundary for Zotero failures (US2, SC-003)

- **Decision**: Use a loopback stub of the write API, served by `Bun.serve` in the test and
  answering the addon's documented JSON, for failures after the import and for the
  implicit-write audit.
- **Rationale**: Tier-1 tests must not write to the user's library. The live suite
  (`tests/server-send-live.ts`) cannot make `/attach` fail after `import_from_url` succeeds.
  `tests/library-e2e.test.ts` already stubs `/version` and `resolve_url` this way with the
  recorded fixtures in `tests/fixtures/zotero/`.
- **Alternatives considered**: A closed port, as `tests/server-send.test.ts` uses. It shows
  only the health-check failure, which happens before any Zotero item exists.

## Markdown on a plain Send to Zotero

- **Finding**: Send to Zotero attaches existing extraction Markdown (`steps_owed`,
  `send.rs:74-88`). Send PDF Only refuses a paper with Markdown or notes (`send.rs:432-450`).
  So the user cannot send a paper that has an extraction to a Zotero item without its
  Markdown.
- **Status**: FR-003 does not forbid this. US1 says "with or without extraction output".
  It is intended: the roadmap Decision Log records the user's decision of 2026-10-07 that
  Send PDF Only refuses an item with notes or Markdown. No task changes this behaviour.

## A refused trash in a replacement (US2/AC4)

- **Finding**: When Zotero refuses to trash the replaced PDF, the item holds two PDFs and the
  record names neither. The next send refuses the item because it holds several PDFs, also when
  Zotero accepts writes again. Reproduced against the loopback stub in ae00541.
- **Decision**: Attach first, save both keys, then trash. The next send trashes the one of these
  two PDFs that has fewer annotations, then does the `pdf` step as for any record.
- **Rationale**: Only the bucket knows which PDFs are its own remainder. `dpkg` does the same: it
  records a package whose configuration "has been started, but not yet completed for some
  reason" as half-configured, and `dpkg --configure --pending` completes it
  ([dpkg(1)](https://man7.org/linux/man-pages/man1/dpkg.1.html)). The bucket already saves the
  collection key that Send PDF Only still owes. A trashed PDF stays restorable in Zotero
  ([Trash](https://www.zotero.org/support/collections_and_tags#trash)).
- **Alternatives considered**: Trash first: a refused attach leaves the item without a PDF.
  Choose among the PDFs of the item by their contents: a PDF that the user put there looks the
  same as the bucket's remainder. Repeat the refused trash automatically: the user decides when
  to send.

## Highlights made after the PDF step (US2/AC5 to AC7, FR-008)

- **Finding**: A send that finishes an earlier send left the `pdf` step out, because the record
  has it. Highlights made between the two sends were in no PDF in Zotero when the paper left the
  library. Send PDF Only had the same gap while its collection had no name, and Send to Zotero and
  Extract while its plugins ran. Reproduced against the loopback stub in cf32dbe.
- **Decision**: Directly before the paper leaves, do the `pdf` step again. It compares the numbers
  of annotations and replaces Zotero's PDF only when the paper has more. Until it is complete, the
  record owes `pdf`. A standalone PDF is replaced as the PDF of an item is.
- **Rationale**: A tool that moves a file compares the copy with the source before it removes the
  source. For `--remove-source-files`, rsync skips the removal of a source whose size or time
  changed after the transfer ([rsync(1)](https://download.samba.org/pub/rsync/rsync.1)). Zotero's
  PDF can have annotations of its own, so equal bytes cannot be the condition.
- **Zotero's reads**: `GET /api/users/0/items?itemKey=<keys>` of Zotero 10.0.8 answers the
  attachments with these keys and omits those in the trash, while `/items/<key>` still answers a
  trashed one with `deleted`. Checked on 2026-12-24.
- **Alternatives considered**: Save a hash of the sent PDF in the record: a new stored field, and
  the comparison stays necessary. Do the `pdf` step last: US1/AC5 puts the PDF before the plugins.
  Compare only at the start of the next send: a highlight made while the plugins run is lost.
  Trash the older standalone PDF first: a refused attach leaves Zotero without the PDF.
- **Limit**: Two PDFs with equal numbers of annotations count as equal.
