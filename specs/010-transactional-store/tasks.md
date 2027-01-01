<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks for Transactional store (dzackgarza/math-pdf-reader#68)

- **Feature:** `010-transactional-store`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks for Transactional store
- **Deliverable:** Tasks for Transactional store
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 6h

### U01 (T001) — 1h [standard]
Paths: server/src/organization.rs, tests/server-store.test.ts, tests/bucket.ts
- [x] T001 Add the gate PDF_BUCKET_TEST_RECORDS_CHANGED between the two record writes of OrganizationStore::prune and the red regression in tests/server-store.test.ts: start on a removed key with its filing and no PDF, kill at the gate, start again, capture the paper. (FR-002)
  - Acceptance: just test-file tests/server-store.test.ts "an interrupted deletion does not change the key of the next capture" fails because the capture gets another key.

### U02 (T002, T003, T008, T004, T005, T006) — 1h [standard]
Paths: server/**, Cargo.toml, Cargo.lock, src/contract/**, scripts/**, tests/**, specs/010-transactional-store/**, justfile
- [x] T002 Add rusqlite, server/src/database.rs and server/src/schema.sql with the complete schema, the read and write transactions and the refusal of a later schema version. (FR-001) *(after: T001)*
  - Acceptance: The server builds, and a database of a later version stops the start with its message.
- [x] T003 Write each record change of organization.rs, sessions.rs, state.rs, store.rs, export.rs, arxiv.rs, send.rs, library.rs, source_routes.rs, guesses.rs and ai.rs as row changes in one transaction. Delete OrganizationStore, FilingLock, the tombstone file and the JSON writers. (FR-002, FR-003, FR-008, FR-012, FR-013) *(after: T002)*
  - Acceptance: The test of T001 passes unchanged. The User Story 1 cases of tests/server-store.test.ts pass with a kill at each gate, and two processes that change one paper both keep their change.
- [x] T008 Write Publication.tla, Publication.cfg and the just recipe machine for the three file operations and their recovery. (FR-011)
  - Acceptance: just machine passes, and it fails when a named step is broken once by hand.
- [x] T004 Give the deletion of a paper its publications row, its gates and its recovery at the next publication. (FR-011, FR-012) *(after: T002, T008)*
  - Acceptance: The User Story 1 scenario 1 case passes with a kill at each gate of the deletion.
- [x] T005 Import the JSON records and the index export when the database is created, in server/src/legacy.rs, and move the originals to legacy-records/. (FR-006, FR-007) *(after: T002)*
  - Acceptance: The User Story 2 cases (except scenario 4 for replacements and extractions) and the User Story 3 cases of tests/server-store.test.ts pass.
- [x] T006 Move each consumer of the JSON store that the plan assigns to unit 2 to the public interface, or to JSON files before the first start. Rename the settings field organizationFile to recordsFile. (FR-003) *(after: T003, T004, T005)*
  - Acceptance: Each case of a changed test file passes through just test-file with its behavioural assertions kept.

### U03 (T007) — 1h [standard]
Paths: server/**, tests/**
- [x] T007 Keep the PDF catalog in the catalog table. Look up one paper by key or digest through an index, compare the directory listing on a miss and in the library listing, and add the command rebuild-catalog. Delete the read caches. (FR-004, FR-005, FR-012) *(after: T006)*
  - Acceptance: The User Story 4 cases of tests/server-store.test.ts pass with the directories of the other papers unreadable during the lookup. The row of a promoted paper whose PDF is gone stays after a listing and after rebuild-catalog, and the next export lists the paper.

### U04 (T009) — 1h [standard]
Paths: server/**, tests/**, specs/010-transactional-store/**
- [x] T009 Move the source replacement and the extraction publication to publications rows, import the unfinished operations and the completed promotion directories of the earlier version, answer each PDF read from one version, and delete the hidden-directory recovery. (FR-006, FR-009, FR-011, FR-012) *(after: T007, T008)*
  - Acceptance: The User Story 5 cases and User Story 2 scenario 4 pass with a kill at each gate. A promoted paper of the earlier version whose PDF is gone keeps its key, lineage and place in the next export. The changed cases of tests/server-sources.test.ts and tests/server-extractions.test.ts pass.

### U05 (T010, T011) — 1h [standard]
Paths: tests/**, README.md, ARCHITECTURE.md, docs/**, specs/**, server/**
- [x] T010 Extend the held metadata answer case of tests/server-send.test.ts with a PDF that has no identifier and no embedded metadata. (FR-010)
  - Acceptance: The case opens, serves, files and tags the paper before the answer, then receives an unidentified answer, and the Zotero stub has no write.
- [x] T011 Correct README.md, ARCHITECTURE.md, docs and the specifications 002 and 006 where they name the JSON files as the store, and correct the restore text of README.md: a start without a database imports the export, and import-index is for another file. (FR-012) *(after: T009)*
  - Acceptance: No maintained document names organization.json, removed.json or reading-sessions.json as the store.

### U06 (T012) — 1h [standard]
Paths: server/src/store.rs, server/src/arxiv.rs, server/src/legacy_operations.rs, tests/bucket.ts, tests/library-api.test.ts, tests/server-send.test.ts, tests/server-sources.test.ts, tests/server-store.test.ts, tests/store.ts, tests/zotero-stub.ts, specs/010-transactional-store/tasks.md
- [x] T012 Remove the linter findings that units 1 to 5 introduced. Store::replace_from_arxiv takes the original item in place of its key and provenance, so that it has seven parameters. The changed test files satisfy the shared ESLint, Biome, complexity and SQL template rules on the changed lines. (FR-009, FR-012) *(after: T009, T010)*
  - Acceptance: clippy reports no too_many_arguments in the server crate. The arXiv replacement and linked replacement cases of tests/server-sources.test.ts, the replacement cases of tests/server-store.test.ts and the held metadata case of tests/server-send.test.ts pass with their assertions kept.
