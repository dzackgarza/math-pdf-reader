# Technical debt: extraction and source discovery

| ID | Source | Debt |
| --- | --- | --- |
| D2 | review 2026-12-24 | `tests/server-titles.test.ts`: the annotation control holds two Python programs as strings. Move them to a tracked file, as `tests/fixtures/arxiv-2609.21174v1-highlighted.py` does. `tests/server-sources.test.ts` has the same construction. |
