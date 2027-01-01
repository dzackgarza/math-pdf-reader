# Contract: Send API

The server routes are in `server/src/send.rs` (`routes`). The bodies are
`SendResponseSchema` and `SendAndExtractResponseSchema` in `src/contract/library.ts`.
Errors use `ApiErrorSchema`. The cross-origin guard (`server/src/guard.rs`) refuses each route
for a page on another site with `403 cross_origin_request`.

| Route | Body | Success |
| --- | --- | --- |
| `POST /api/items/<key>/zotero` | none | `200 SendResponse` |
| `POST /api/items/<key>/zotero/extracted` | none | `200 SendAndExtractResponse` |
| `POST /api/items/<key>/zotero/pdf-only` | none | `200 SendResponse`: `created: true`, `performed: ["pdf"]`; for a send that finishes an earlier one, `created: false`, `performed: []` when Zotero's PDF stays, `created: true`, `performed: ["pdf"]` when it attaches the paper again, and `created: false`, `performed: ["pdf"]` when it finishes a replacement that Zotero refused to trash |

| Error | When | Zotero contacted |
| --- | --- | --- |
| `409 already_sent` | A record exists with no step owed. For `/zotero` and `/extracted`, the record is a standalone attachment. For `/pdf-only`, a record of a Zotero item exists, or one of a standalone attachment with no `pendingCollectionKey` and no step owed. | No |
| `409 pdf_only_refused` | `/pdf-only` on an unsent item with notes or an extraction, or on a standalone attachment that is not finished when the item has notes | No |
| `503 zotero_unavailable` | In a send that writes to Zotero, the health check (`GET /version`) fails: not running, no addon, or the addon lacks `import_store_attachments` | Health check only |
| `502 zotero_failed` | After the health check, Zotero refused or did not answer a write or read, or answered JSON that does not match the documentation. The item holds several PDFs after an unfinished replacement is finished. For `/pdf-only`, the read of the collection's name failed. | Yes |
| `404 unknown_item` | No stored item has the key | No |
| `422 unreadable_pdf` | The store cannot read the PDF of the item | No |
| `404 unknown_plugin` | `/extracted`: the configured chain names a plugin that the manifest does not have. The PDF is in Zotero. | Yes |
| `502 plugin_contract_broken` | `/extracted`: a plugin exited 0 without the files that its contract names. The PDF is in Zotero. | Yes |

On every error the item stays in the library with its PDF. A `zotero_failed` error after
`import_from_url` leaves `zotero.status = "sent"` with the remaining steps in `pending`. When
Zotero attached the new PDF but refused to trash the one it replaces, `pdf` is in `pending`
and the record has `pendingReplacement`. When Zotero refused a part of the comparison before the
paper leaves, `pdf` is in `pending`. When Zotero has the standalone PDF and only the read of its
collection's name failed, `pending` is empty and the record has `pendingCollectionKey`. The next Send to
Zotero, with or without Extract, finishes a Zotero item. The next Send PDF Only of a paper
without notes finishes a standalone attachment ([data-model.md](../data-model.md), *What a record owes*).

## Write API calls (Zotero side)

The client is `server/src/zotero.rs`. Calls: `GET /version`, `POST /write` with
`import_from_url`, `update_item_fields`, `attach_note`, `trash_item`, and `resolve_url` (for
Retrieve metadata, which saves nothing). Also `POST /attach`, and reads of
`/api/users/0/items/<key>/children` and `/file/view/url`. FR-005 adds
`get_selected_collection` and `collection_keys` on `import_from_url`. For the send target it
reads the `collection_key` of a standalone attach answer, the collections of a standalone
attachment that a refused trash left (`/api/users/0/items?itemKey=<keys>`, which omits the trash) and the collection's name from
`/api/users/0/collections/<key>`.

## Send target

Each `SendResponse` names where the item is in Zotero after the send, in `target`:

| `target.kind` | When |
| --- | --- |
| `collection` | A collection is selected in Zotero's pane; `collectionKey` is its key and `collectionName` its name. |
| `library` | The library root, or another row that is not a collection, is selected. |
| `earlier_send` | The send finishes an earlier send and files nothing. |

Send to Zotero takes the name from the `get_selected_collection` answer. Send PDF Only gets
only the key from the attach answer, so it reads the name from Zotero's local API after it
saves the attachment and collection keys. If that read fails, the send returns the Zotero
error and keeps the local PDF. A retry compares the paper with that attachment, replaces it when
the paper has more annotations, and reads the name using the saved key. Once the name
is available, the send applies Keep offline and reports the destination.

The library UI's message names the target: "in the collection “<name>”", "in My
Library", or, for a send that finishes an earlier send, "Already in Zotero from an earlier
send".

## Sends in the library UI (`src/web/libraryActions.ts`)

- A send first closes the item's reader tab once its annotations are saved, so the send
  carries them. While the send runs or after it fails, the inspector shows its state; a
  completed send takes the item out of the bucket.
- The three ways: Send to Zotero (to the Zotero item that the write API finds for the PDF
  URL), Send to Zotero and Extract (the same, then the configured chain of extraction
  plugins, whose first successful extraction it attaches), and Send PDF Only (the PDF alone, as a standalone
  attachment, for a PDF whose URL names no paper).
- When a Send PDF Only is not finished (`pendingCollectionKey`, or a step in `pending`), the
  inspector's button is Finish Send PDF Only and its menu of other sends is disabled. When
  nothing is owed, the button is In Zotero, and both are disabled.
- After Send to Zotero and Extract, the message names the target and which extraction went to Zotero. When no plugin extracted the PDF, the message is an alert, and the
  PDF is in Zotero all the same.

## Proof notes for `tests/server-send*.test.ts`

- Zotero is a closed port, a replay of Zotero without the write API, or the loopback stub
  `tests/zotero-stub.ts`. No test writes to a real library.
- A send that contacts a closed Zotero port answers `503 zotero_unavailable`. So a `409`
  refusal against a closed port proves the send refused before the health check.
- A request under another host name, with `Sec-Fetch-Site: same-origin`, is what a page on a
  domain that resolves to 127.0.0.1 sends (DNS rebinding). `fetch()` writes the `Host` header
  from the URL, so the test sends it through `node:http`.

## The loopback Zotero stub (`tests/zotero-stub.ts`)

The stub is a loopback Zotero for tests that must not write to the user's library. It
answers in the shapes that the write API documents (the addon's `openapi.yaml`, 3.11.2) and
that Zotero's local API serves. It keeps the items and children that the requests make, and
it records each request (method, path with query, JSON body of a POST), so a test can read
what Zotero would hold and what the bucket asked for. It stores the bytes of each attachment,
and `GET /api/users/0/items/<key>/file/view/url` answers the `file://` URL of the stored file.

- `selection` is the row selected in Zotero's pane: a collection (key and name), a row that
  is not a collection (the library root or a saved search), or no row because no Zotero
  window is open (409 for each operation that reads the selection).
- `GET /api/users/0/items?itemKey=<keys>` answers the attachments with these keys. `trash_item`
  removes an attachment, standalone or of an item, from what the stub holds.
- `GET /api/users/0/collections/<key>` answers the selected collection with its name, and
  404 for any other key, as the local API does for an unknown key.
- `refuse` answers a request with Zotero's refusal (the write API's `ErrorResponse`) instead
  of the stub's own answer; `null` lets the stub answer.
- `writes()` lists each write the bucket asked for: each `/write` operation and each
  `/attach`.
