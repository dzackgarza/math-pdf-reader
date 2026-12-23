# Tasks for [Transactional store](https://github.com/dzackgarza/math-pdf-reader/issues/68)

Units 1 to 5 go to `main` in one push. No unit is published alone.

<!-- itree-task-document:v1:start -->
### Unit 1: T001
Paths: server/src/organization.rs, tests/server-store.test.ts, tests/bucket.ts
Focused preparation: just test-prepare web
- [X] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Add the gate PDF_BUCKET_TEST_RECORDS_CHANGED between the two record writes of OrganizationStore::prune and the red regression in tests/server-store.test.ts: start on a removed key with its filing and no PDF, kill at the gate, start again, capture the paper. (FR-002)"
    acceptance = "just test-file tests/server-store.test.ts \"an interrupted deletion does not change the key of the next capture\" fails because the capture gets another key."
### Unit 2: T002, T003, T008, T004, T005, T006
Paths: server/**, Cargo.toml, Cargo.lock, src/contract/**, scripts/**, tests/**, specs/010-transactional-store/**, justfile
Focused preparation: just test-prepare web
- [X] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Add rusqlite, server/src/database.rs and server/src/schema.sql with the complete schema, the read and write transactions and the refusal of a later schema version. (FR-001)"
    acceptance = "The server builds, and a database of a later version stops the start with its message."
- [X] T003 id = "T003"
    order = 2
    prerequisites = ["T002"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Write each record change of organization.rs, sessions.rs, state.rs, store.rs, export.rs, arxiv.rs, send.rs, library.rs, source_routes.rs, guesses.rs and ai.rs as row changes in one transaction. Delete OrganizationStore, FilingLock, the tombstone file and the JSON writers. (FR-002, FR-003, FR-008, FR-012, FR-013)"
    acceptance = "The test of T001 passes unchanged. The User Story 1 cases of tests/server-store.test.ts pass with a kill at each gate, and two processes that change one paper both keep their change."
- [X] T008 id = "T008"
    order = 3
    prerequisites = []
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Write Publication.tla, Publication.cfg and the just recipe machine for the three file operations and their recovery. (FR-011)"
    acceptance = "just machine passes, and it fails when a named step is broken once by hand."
- [X] T004 id = "T004"
    order = 4
    prerequisites = ["T002","T008"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Give the deletion of a paper its publications row, its gates and its recovery at the next publication. (FR-011, FR-012)"
    acceptance = "The User Story 1 scenario 1 case passes with a kill at each gate of the deletion."
- [X] T005 id = "T005"
    order = 5
    prerequisites = ["T002"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Import the JSON records and the index export when the database is created, in server/src/legacy.rs, and move the originals to legacy-records/. (FR-006, FR-007)"
    acceptance = "The User Story 2 cases (except scenario 4 for replacements and extractions) and the User Story 3 cases of tests/server-store.test.ts pass."
- [X] T006 id = "T006"
    order = 6
    prerequisites = ["T003","T004","T005"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Move each consumer of the JSON store that the plan assigns to unit 2 to the public interface, or to JSON files before the first start. Rename the settings field organizationFile to recordsFile. (FR-003)"
    acceptance = "Each case of a changed test file passes through just test-file with its behavioural assertions kept."
### Unit 3: T007
Paths: server/**, tests/**
Focused preparation: just test-prepare web
- [X] T007 id = "T007"
    order = 7
    prerequisites = ["T006"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Keep the PDF catalog in the catalog table. Look up one paper by key or digest through an index, compare the directory listing on a miss and in the library listing, and add the command rebuild-catalog. Delete the read caches. (FR-004, FR-005, FR-012)"
    acceptance = "The User Story 4 cases of tests/server-store.test.ts pass with the directories of the other papers unreadable during the lookup. The row of a promoted paper whose PDF is gone stays after a listing and after rebuild-catalog, and the next export lists the paper."
### Unit 4: T009
Paths: server/**, tests/**, specs/010-transactional-store/**
Focused preparation: just test-prepare web
- [X] T009 id = "T009"
    order = 8
    prerequisites = ["T007","T008"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Move the source replacement and the extraction publication to publications rows, import the unfinished operations and the completed promotion directories of the earlier version, answer each PDF read from one version, and delete the hidden-directory recovery. (FR-006, FR-009, FR-011, FR-012)"
    acceptance = "The User Story 5 cases and User Story 2 scenario 4 pass with a kill at each gate. A promoted paper of the earlier version whose PDF is gone keeps its key, lineage and place in the next export. The changed cases of tests/server-sources.test.ts and tests/server-extractions.test.ts pass."
### Unit 5: T010, T011
Paths: tests/**, README.md, ARCHITECTURE.md, docs/**, specs/**, server/**
Focused preparation: just test-prepare web
- [X] T010 id = "T010"
    order = 9
    prerequisites = []
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Extend the held metadata answer case of tests/server-send.test.ts with a PDF that has no identifier and no embedded metadata. (FR-010)"
    acceptance = "The case opens, serves, files and tags the paper before the answer, then receives an unidentified answer, and the Zotero stub has no write."
- [X] T011 id = "T011"
    order = 10
    prerequisites = ["T009"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Correct README.md, ARCHITECTURE.md, docs and the specifications 002 and 006 where they name the JSON files as the store, and correct the restore text of README.md: a start without a database imports the export, and import-index is for another file. (FR-012)"
    acceptance = "No maintained document names organization.json, removed.json or reading-sessions.json as the store."
### Unit 6: T012
Paths: server/src/store.rs, server/src/arxiv.rs, server/src/legacy_operations.rs, tests/bucket.ts, tests/library-api.test.ts, tests/server-send.test.ts, tests/server-sources.test.ts, tests/server-store.test.ts, tests/store.ts, tests/zotero-stub.ts, specs/010-transactional-store/tasks.md
Focused preparation: just test-prepare web
- [ ] T012 id = "T012"
    order = 11
    prerequisites = ["T009","T010"]
    requirements = []
    evidence = {"pending":"result of the acceptance"}
    goals = []
    description = "Remove the linter findings that units 1 to 5 introduced. Store::replace_from_arxiv takes the original item in place of its key and provenance, so that it has seven parameters. The changed test files satisfy the shared ESLint, Biome, complexity and SQL template rules on the changed lines. (FR-009, FR-012)"
    acceptance = "clippy reports no too_many_arguments in the server crate. The arXiv replacement and linked replacement cases of tests/server-sources.test.ts, the replacement cases of tests/server-store.test.ts and the held metadata case of tests/server-send.test.ts pass with their assertions kept."
<!-- itree-task-document:v1:end -->
