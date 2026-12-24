# Quickstart: Library Organization

## Run the focused API tests

```bash
just test-prepare server
just test-file tests/library-api.test.ts 'filing survives a server restart, and deleting the filing leaves every item intact'
```

## Run the focused UI tests

`tests/library-window.ts` captures its fixture PDFs once for each file and gives each case a
fresh copy, bucket and browser context. Select one complete literal case:

```bash
just test-prepare web
just test-file tests/library-items.test.ts 'the row context menu adds a tag and files into a new collection'
```

## CI acceptance

`tests/library-collections.test.ts` checks every quick filter and its second-click reset in
`the Library entry counts the PDFs; each quick filter shows exactly the PDFs it names, says so when none match, and a second click clears it`.
`tests/library-sources.test.ts` checks source and mirror status in
`Verify marks a PDF whose URL no longer serves it Offline; a mirror that serves it keeps it Cached`.
`collection cards show counts and pins; a collection keeps a description, Keep offline and its activity; New Topic tags the chosen rows`
checks collection editing and activity. CI runs these cases through `just test-ci`.

## How the library UI tests work

`tests/library-*.test.ts` proves the library window's workflows in the real UI. The app
serves the built web bundle over a temporary bucket of fixture PDFs, and Puppeteer drives it
in Chromium. Screenshots of each state go to `$TMPDIR/pdf-bucket-library-e2e`.

- **Bundle.** `just test-prepare web` builds the production bundle explicitly.
  The test verifies its input and output fingerprints and never rebuilds it.
- **Fixtures.** The fixtures come in through the real capture endpoint. A local publisher
  serves each fixture path; a test can change what a path serves. The reading copy is the
  ten-page notes with a comment after their end: the pages are the same, but the bytes
  differ, so the store keeps it as a separate item. `outlined-notes.pdf` asks viewers to
  open its outline (`/PageMode /UseOutlines`).
- **Zotero.** The bucket gets a Zotero URL on a port where nothing listens, so a send fails
  and writes nothing. The send tests use the loopback Zotero stub instead.
- **A test past its time limit.** The focused runner fails and terminates its owned
  process group, preserving the full log. Each case normally closes its browser
  context and stops its private bucket in cleanup.
- **Text waits.** `shows` reads the element's own text. `::-p-text` also matches a value
  typed into a field, so it would pass before the server has the change. For the same
  reason, the Verify test finds a mirror by its link in the sources list, not by its text.
- **Tests that add PDFs.** A test that captures, imports or opens its own PDFs deletes them
  at its end, so later tests see the fixtures as they were.
- **Proof that a filter or rule works.** Each quick filter must keep some items and drop
  others. A smart collection's two rule readings ("all" and "any") must give different
  lists, or the edit proves nothing.
- **Guess Metadata.** The browser answers each guess, so no model provider is reached; the
  test records which keys the library asked for. The action reports once every guess it
  asked for has answered.
- **Rebuild.** The index export is written after each change. The test waits until the
  export holds the item before it deletes that item's PDF.
- **Grid view.** A case verifies persistence through its own revisits; another
  case starts with a fresh browser context.
- **Description.** An empty description clears the collection's description.
