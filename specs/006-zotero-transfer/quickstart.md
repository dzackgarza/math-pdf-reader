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

## Timed user trials for SC-004

Use the installed app and a test Zotero library with a destination collection selected.
For each trial, present the library view with an unsent paper and ask the participant
to send that paper to Zotero. Start timing when the participant receives the request.
Stop when the app confirms the send. Verify the paper and PDF reached the selected
collection. Record the elapsed time and outcome for every trial, including failed
and abandoned sends. Use a fresh unsent paper each time.

Report the number of correct sends completed in under 30 seconds divided by the
number of trials started. SC-004 requires at least 90%. With ten trials, at least
nine must qualify.

## CI acceptance

`tests/server-send.test.ts` checks that capture, reading, annotation, extraction
and filing make no Zotero write. Its selected-collection send case checks the PDF
attachment and collection. `tests/library-e2e.test.ts` checks the inspector
send and the unavailable-Zotero alert. The real Zotero suite
(`just test-zotero-live`) removes its test items.

`scripts/connector_save.py` exercises the unmodified browser Zotero Connector
and prints the saved item and PDF attachment. Its title and PDF assertions
still need a CI case. Until then, open `/read/<key>` in a browser with the
Zotero Connector and save. Confirm the item takes the page's title and PDF.
