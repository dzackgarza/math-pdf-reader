# Quickstart: Deliberate Zotero Transfer Validation

## Tier 1 (no Zotero writes)

```bash
just test-prepare server
just test-file tests/server-send.test.ts 'a send while Zotero is not running says to start Zotero and records no Zotero item'
```

For reader citation tags, select the complete case named `a captured PDF is served
at its PDF URL and read back into a reader page with citation tags` in
`tests/server-capture.test.ts`. Run one affected case per invocation.

Expected: each send against a closed Zotero port answers `zotero_unavailable` and keeps the
item unsent; refusals answer without contacting Zotero; reader pages carry `citation_title`,
`citation_author` and `citation_pdf_url`. Against the loopback write API
(`tests/zotero-stub.ts`), only a send writes to Zotero, a send files the item in the selected
collection, and each failed send keeps the local paper.

## Live suite (writes to the real Zotero library)

Run only with Zotero 8 and the local write API addon running, and with My Library (not a
collection) selected in Zotero's pane: the suite fails before any send otherwise. The suite
moves every item it creates to Zotero's trash. The file refuses to run unless `ZOTERO_LIVE=1`,
which the recipe sets, and each test name starts with "writes to the real Zotero library".

```bash
just test-zotero-live
```

Expected: each paper becomes its own Zotero item with one "Full Text PDF". Send PDF Only
makes a standalone attachment with no parent. Send to Zotero and Extract stops at the first
plugin that succeeds and attaches `<ZoteroKey>_extracted.md`.

## CI acceptance

`tests/server-send.test.ts` checks that capture, reading, annotation, extraction
and filing make no Zotero write. The selected-collection send case of
`tests/server-send-collections.test.ts` checks the PDF attachment and collection
against the loopback write API. In
`tests/library-send.test.ts`, `each send control sends its way and names where the paper went in Zotero: the details menu, the details pane's button, the row and tab context menus and the palette`
selects a collection in the loopback API, presses the inspector's **Send to Zotero**
button, checks the destination and one PDF child, and checks that the local row
disappears. The file also checks the unavailable-Zotero alert. The real Zotero suite
(`just test-zotero-live`) removes its test items.

`tests/connector_workflow.py::test_connector_saves_bucket_title_and_pdf`
opens the reader in Chromium with the unmodified Zotero Connector and saves
to a disposable Zotero library. It reads the saved title through Zotero's
local API and compares the stored attachment bytes with the bucket PDF.
`tests/connector_workflow.py::test_inspector_sends_pdf_to_selected_zotero_collection`
creates and selects a collection through the real local write API in a disposable
Zotero profile, presses **Send to Zotero** in the inspector, and checks that the
item is in that collection with one PDF and is gone from the bucket. `just test-ci`
runs both isolated cases.
