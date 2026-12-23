# Interfaces of the transactional store

The specification's Interfaces table owns the messages. This file gives the exit status and the reader of each.

| Interface | Success | Failure |
| --- | --- | --- |
| Start of `pdf-bucket serve` and of each command that opens the directory | the database exists and no unfinished operation stays | status 1; one line `legacy records: FILE: REASON` or `index export: FILE: REASON` on standard error; no database, no changed file. For a database of a later schema version, one line that names the version; no changed file |
| `pdf-bucket rebuild-catalog` | status 0; `catalogued N items` | status 1 after all readable PDFs are catalogued; `KEY: REASON` for each other PDF on standard error |
| `pdf-bucket export-index`, `import-index`, `forget`, `rebuild-cache` | as before | as before; the refusal of `import-index` names `bucket.sqlite` |
| `GET /api/settings` | `recordsFile` is the absolute path of `bucket.sqlite` | |
| Each other HTTP route | as before | as before |

A server whose data directory is missing or not writable still starts and reports that it is not ready. It opens the database at the first request that needs it.
