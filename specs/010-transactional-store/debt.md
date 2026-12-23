# Technical debt: transactional store

| ID | Source | Debt |
| --- | --- | --- |
| D3 | audit 2026-12-24 | `server/src/legacy_operations.rs`: `Classified` uses text as its error type. Give the reason for a refusal a named type and convert it to text where the row is stored. |
| D4 | audit 2026-12-24 | `server/src/publication.rs`: `is_committed` selects between two behaviours in `finish_replacement` and `finish_extraction`. Split the prepared path and the committed path into separate functions. |
