# Validation guide: Transactional store

Prerequisite: the server and web assets of the commit hook (`just test-prepare web`). Each command runs one file or one named case in a private data directory.

| Command | Proves |
| --- | --- |
| `just test-file tests/server-store.test.ts` | a kill during a forget and an export, two processes, a refused change |
| `just test-file tests/server-store-deletion.test.ts` | a kill at each step of a deletion and during a recapture |
| `just test-file tests/server-store-import.test.ts` | import of the JSON records with a kill at each step |
| `just test-file tests/server-store-refused-import.test.ts` | damaged files and later versions stop the start |
| `just test-file tests/server-store-unfinished.test.ts` | import of the replacements and extractions that the JSON version left unfinished |
| `just test-file tests/server-store-unfinished-links.test.ts` | import of the linked arXiv items that the JSON version hid |
| `just test-file tests/server-store-rebuild.test.ts` | lost database, filing from the export |
| `just test-file tests/server-store-catalog.test.ts` | indexed lookup, catalog rebuild |
| `just test-file tests/server-replacement-interruption.test.ts` | source replacement with a kill at each step |
| `just test-file tests/server-promotion-interruption.test.ts` | recovery of a promotion interrupted at publication |
| `just test-file tests/server-replacement-concurrency.test.ts` | coherent reads, simultaneous promotions |
| `just test-file tests/server-replacement-foreign-files.test.ts` | a foreign change |
| `just test-file tests/server-extraction-publication.test.ts CASE` | extraction publication with a kill at each step |
| `just test-file tests/index-export.test.ts CASE` | export, import, removed keys |
| `just test-file tests/server-send.test.ts CASE` | reading without the metadata service |
| `just machine` | the publication model |

Push QC on `main` runs the complete suites.
