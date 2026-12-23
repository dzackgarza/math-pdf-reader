# Technical debt: extraction and source discovery

| ID | Source | Debt |
| --- | --- | --- |
| D1 | review 2026-12-24 | `server/src/app.rs`, `store`: when the read of the current item fails after a background metadata lookup, the error is discarded and the outcome is published. Write the error to the server log, as `titles.rs` does for lookups. |
| D2 | review 2026-12-24 | `tests/server-titles.test.ts`: the annotation control holds two Python programs as strings. Move them to a tracked file, as `tests/fixtures/arxiv-2609.21174v1-highlighted.py` does. `tests/server-sources.test.ts` has the same construction. |
