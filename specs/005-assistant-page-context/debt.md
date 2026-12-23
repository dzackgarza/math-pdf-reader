# Technical debt: assistant page context

| ID | Source | Debt |
| --- | --- | --- |
| E2 | analysis 2026-12-05 | FR-001 to FR-014 and SC-001 to SC-006 map to the 009 task list only as a group (T007, T008, T009, T014); FR-010 has no task of its own. |
| A1 | analysis 2026-12-05 | FR-011 repeats FR-003. |
| D1 | review 2026-12-23 | `docs/architecture/source-files.csv` and `docs/architecture/model.json` are a frozen census of the sources; delete them. |
| D2 | review 2026-12-23 | Commit 41c1cd9 amended the constitution outside a workflow run. |
| D3 | review 2026-12-23 | Papers extracted before the page index (for example arXiv math/0007048v1) keep their old extraction until the next extraction run. |
| A2 | analysis 2026-12-05 | FR-006, FR-009, FR-010 and FR-014 overlap on the use of the text layer; FR-014 includes FR-010. |
