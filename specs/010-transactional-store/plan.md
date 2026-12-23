# Implementation Plan: Transactional store

**Branch**: `main` | **Date**: 2026-12-23 | **Spec**: [spec.md](spec.md)
**Tier**: implementation-adjacent, work unit [#68](https://github.com/dzackgarza/math-pdf-reader/issues/68) of the roadmap [#4](https://github.com/dzackgarza/math-pdf-reader/issues/4).
**Prerequisite**: [type-system-prepass.md](type-system-prepass.md). Design: [research.md](research.md), [data-model.md](data-model.md), [contracts/store-interfaces.md](contracts/store-interfaces.md), [quickstart.md](quickstart.md).

## Summary

One SQLite database replaces `organization.json`, `removed.json`, `reading-sessions.json`, the in-memory catalog and the hidden-directory state. PDFs and extractions stay files. Each record change is one transaction on rows. Three file operations keep their intent in the database.

## Technical Context

**Language**: Rust 2021 server, TypeScript contract and tests, Python PDF worker (unchanged).
**New dependency**: `rusqlite` with `bundled`.
**Storage**: `DATA/bucket.sqlite`.
**Testing**: Bun tests that start the real server binary with the feature `arxiv-fixtures`, which has the kill gates; TLC for the model.
**Performance, constraints, scale**: Not stated by the request, except that a lookup by key or digest uses an index.

## Constitution Check

| Principle | Result |
| --- | --- |
| Provenance travels with the PDF; the index is derivable | The catalog is derived. The PDF format does not change. The files are readable without the database. |
| One directory for each paper | Unchanged. The database is in the data root and not in a paper directory. |
| Source fidelity and failures | A damaged source stops the start and is named. No source is replaced by an empty one. |
| Tests at the real boundary | Each unit starts the real server on real files and kills the real process. |
| Zotero only by the send action | Unchanged. |

No violation.

## Structure

| File | Change |
| --- | --- |
| `server/src/database.rs`, `server/src/schema.sql` | new: open, schema, read and write transactions |
| `server/src/legacy.rs` | new: the one import |
| `server/src/organization.rs`, `sessions.rs`, `state.rs` | record functions on a transaction; `OrganizationStore`, `FilingLock` and the JSON writers go |
| `server/src/index.rs` | the catalog; the caches and the scan for each lookup go |
| `server/src/publication.rs` | new: the three operations and their recovery; `extraction_publication.rs` and the `clean_pending_*` and `missing_promotions` functions go |
| `server/src/arxiv.rs`, `store.rs`, `layout.rs`, `library.rs`, `app.rs`, `ai.rs`, `export.rs`, `main.rs`, `lib.rs`, `send.rs`, `guesses.rs`, `source_routes.rs` | callers |
| `specs/010-transactional-store/Publication.tla`, `.cfg`, `justfile` | the model and its recipe `machine` |
| `src/contract/library.ts` | the settings field `organizationFile` becomes `recordsFile` |

## Units

Each unit is one commit in this order and depends on the one before it. No unit is published to `main` alone after unit 1's red test: the application installs the head of the checkout at its next start, and the schema has one version, so units 1 to 5 go to `main` in one push. Push QC then runs the complete acceptance.

| Unit | Content | Acceptance |
| --- | --- | --- |
| 1 | The regression of the reported defect in `tests/server-store.test.ts`. The data directory has the remains of an interrupted deletion: a removed key, its filing and no PDF. The real server starts with a gate between the two record writes that repair this state, is killed at the gate and starts again. The unit adds that gate (`PDF_BUCKET_TEST_RECORDS_CHANGED` in `OrganizationStore::prune`) and changes no behaviour. | The assertion is that the next capture of the paper gets the key that it had, without the old tag. It fails on the present code: the removed key is gone, the filing stays, and the capture gets another key. In unit 2 the same gate is before the commit of a record transaction, and the test stays unchanged. |
| 2 | Database, schema, records, import, commands. The model of the three file operations, before the first of them is written. Removal with its intent. Deletion of `OrganizationStore`, `FilingLock`, the tombstone file and the JSON writers. | The test of unit 1 passes unchanged. User Stories 1, 2 (except scenario 4 for replacements and extractions) and 3 pass in `tests/server-store.test.ts`. Each consumer in the table *Consumers of the JSON store* that names unit 2 passes. `just machine` passes and fails with a named broken step (recorded once in the commit body). |
| 3 | Catalog and indexed lookup, `rebuild-catalog`. Deletion of the read caches. | User Story 4. For scenario 1 every other paper's directory is not readable during the lookup, and the lookup succeeds. |
| 4 | Replacement and extraction on the publication rows, import of unfinished legacy operations, coherent PDF answers. The import also reads each completed promotion directory (`.promotion-TOKEN-UUID/source.pdf` without `pending.pdf`): its record becomes the catalog row of the promoted paper, and the directory moves to `legacy-records/`, because it can hold the only copy of a paper whose PDF is gone. Deletion of the hidden-directory recovery. | A promoted paper of the previous version whose PDF is gone and that the export does not list keeps its key, lineage and place in the next export after the import. User Story 5 and User Story 2 scenario 4 pass, with a kill at each gate. |
| 5 | User Story 6 test with a held metadata answer. Documents that name the JSON files: `README.md`, `ARCHITECTURE.md`, `docs/architecture`, `docs/m2.md`, `docs/m3.md`, `docs/m5.md`, `specs/002-library-organization`, `specs/006-zotero-transfer`. | The test passes. No document says that the JSON files are the store. |

### Consumers of the JSON store

Each consumer seeds records through the public interface, or through JSON files before the first start, and reads them through the public interface. Each assertion about behaviour stays.

| Consumer | Dependency | Unit |
| --- | --- | --- |
| `tests/store.ts` helpers and their callers in `tests/index-export.test.ts`, `tests/library-api.test.ts`, `tests/server-send.test.ts`, `tests/server-sources.test.ts`, `tests/library-e2e.test.ts` | read or write `organization.json`, `reading-sessions.json` or `removed.json` | 2 |
| `tests/cache-evidence.ts`, `scripts/library_screenshots.py` | write `organization.json` | 2 |
| `tests/server-capture.test.ts`, `tests/server-extractions.test.ts`, `tests/server-status.test.ts` | exact listing of the data root; the listing leaves out the three database files | 2 |
| `tests/server-sources.test.ts`, the case that replaces `organization.json` with a directory | failure of the filing read before a promotion changes files; the new injection renames the `filings` table through a second connection during the request, and the assertions stay | 2 |
| `tests/server-sources.test.ts`, the cases that name `.promotion-*`, `.replacement-*` or `.linked-retired-*` | hidden-directory state | 4 |

`origin/main` is merged at each unit boundary. The focused tests of the merged files run again.

## Execution order

| Capability | Provider | First use |
| --- | --- | --- |
| real server process with fixtures | `serveBucket` in `tests/bucket.ts`, `just test-prepare web` | unit 1 |
| kill gates | `test_gate` in `server/src/store.rs` | unit 1 adds the record gate, units 2 and 4 the others |
| `publications` table | unit 2 | units 2 and 4 |
| `catalog` table | created in unit 2 with the schema, filled in unit 3 | unit 3 |
| lineage index | unit 3 | unit 4 |
| TLC jar and Java | `~/.cache/tla2tools`, fetched by the recipe `machine` | unit 2 |
| `Publication.tla` | unit 2 | units 2 and 4 |

The scan in `index.rs` keeps its callers until unit 3. The hidden-directory recovery keeps its callers until unit 4.

## Risks

| Risk | Treatment |
| --- | --- |
| A unit of another worker changes the same server file | merge at each boundary; both behaviours stay |
| The owner's data is imported by the first start after the push | the originals keep their bytes in `legacy-records/`; the import is one transaction |
