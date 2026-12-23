# Data Model: Reader Workspace Architecture

| Spec entity | Code today | Fields | Gap |
| --- | --- | --- | --- |
| Reader Manager | EmbedPDF DocumentManagerPlugin in the one `PDFViewer` (`src/web/reader/Reader.tsx`), with `newHost()` state (`src/web/reader/readerHost.ts`) | manager: `documentOrder`, `activeDocumentId`, per-document zoom and scroll; host: `tabs`, `focus`, `moving` | none |
| Workspace Tab | `PaperTab` (`src/web/reader/readerHost.ts`), one record for each PDF tab, in tab order in the host's `tabs`; reported as `TabEntry` in `ReaderProjection {tabs, active}` | key, title, state: sleeping (where it opens again), loading (its opening), failed (its opening, message), open (its opening, storage, item, preferences, laid out or not, last position, last showing) | none |
| Reading Record | `ReadingSchema` (`src/contract/library.ts`), written by `PUT /api/items/<key>/reading` | `unread`, or `viewed` with page, pages, zoom, viewedAt; zoom is absent from records written before the reader reported it | none |
| PDF Revision | the stored PDF; its SHA-256 ETag; `X-Pdf-Edition` | bytes, entity tag, provenance | none |
| Window Tabs | `WindowTabsSchema` (`src/contract/library.ts`), in session storage under `WINDOW_TABS_KEY` | tabs in order (key, title, position or null), shown key or null, `fromReaderReload` | lives for one reload of one window |
| Position (support) | `Position` (`src/web/reader/documentStorage.ts`) | pageNumber, x, y, zoom | lives only in memory |
| Opening (support) | `Opening` (`readerHost.ts`) | where the PDF opens; its identity is the identity of one request to open the PDF | lives only in memory |

## State transitions of a PDF tab

[ReaderTabs.tla](ReaderTabs.tla) is the machine: a tab's states, the requests, saves and EmbedPDF closes that overlap
them, and the order of the tabs. `just check-reader-tabs CONFIG` checks one configuration of it with TLC, and CI checks each one.

| Configuration | What it checks |
| --- | --- |
| `ReaderTabs.cfg` | The safety properties, for three tabs |
| `RepeatedOpenings.cfg` | The safety properties, for one tab that opens four times |
| `OpeningsEnd.cfg` | Each opening ends |
| `StaleFailure.cfg` | A property fails when a failed request can change a tab whose current opening is another one |
| `OpensWhileClosing.cfg` | A property fails when a PDF opens in EmbedPDF before its earlier document closed |
| `AppendsOnWake.cfg` | A property fails when a PDF that wakes goes to the end of EmbedPDF's order |

The model leaves out which tab shows, the choice of the tab that sleeps (contracts/reader-control.md, Sleep), a failed
close in EmbedPDF (contracts/reader-control.md, Opening) and the save conflict (contracts/viewer.md).

## Validation rules

- A reading PUT names the edition it was read from; the server refuses a page beyond
  the page count (400) and an unknown key (404).
- A PDF PUT carries `If-Match` with the stored ETag; a stale tag gets 412 and no write;
  no tag gets 428.
