# Validation guide: Transactional store

Prerequisite: the server and web assets of the commit hook (`just test-prepare web`). Each command runs one file or one named case in a private data directory.

| Command | Proves |
| --- | --- |
| `just test-file tests/server-store.test.ts` | import of the JSON records, damaged files, lost database, kill at each record step, two processes, indexed lookup, catalog rebuild |
| `just test-file tests/server-sources.test.ts CASE` | source replacement with a kill at each step, coherent reads, a foreign change |
| `just test-file tests/server-extractions.test.ts CASE` | extraction publication with a kill at each step |
| `just test-file tests/index-export.test.ts CASE` | export, import, removed keys |
| `just test-file tests/server-send.test.ts CASE` | reading without the metadata service |
| `just machine` | the publication model |

Push QC on `main` runs the complete suites.
