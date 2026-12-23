# Feature Specification: Transactional store for the reading inbox

**Feature Branch**: `010-transactional-store`
**Created**: 2026-12-23
**Status**: Draft
**Input**: [Issue #68](https://github.com/dzackgarza/math-pdf-reader/issues/68) with its comments; closed issues #69 (coherent editions) and #70 (reading history and the independent inbox) give the boundary. The issue owns the requirements. This specification states them as observable behaviour and records the decisions that the issue leaves to the implementer.

## Purpose

The bucket keeps what the reader knows about each PDF: collections, tags, notes, reading state, saved searches, activity, reading sessions, Zotero links and the keys removed on purpose. These records must stay correct when the program stops at any moment and when the command line and the application write at the same time. The PDF and its extraction stay ordinary files that any program opens.

## User Scenarios & Testing

### User Story 1 - An action on records is complete or did not occur (Priority: P1)

The user deletes, forgets, recaptures or files papers. A crash, a kill or a full disk during the action does not leave a part of it.

**Why this priority**: This is the defect of the issue. A kill between the two JSON writes of a deletion leaves the filing of a deleted PDF; a later interruption makes it permanent and changes the key of the next capture.

**Independent Test**: Stop a real server process at each step of the action, start it again, and compare the library, the filing and the files with the state before the action and the state after it.

**Acceptance Scenarios**:

1. **Given** a filed paper, **When** the process is killed at any step of its deletion, **Then** after the next start either the paper has its PDF and all its filing, or the paper, its filing and its place in the missing list are gone and its key counts as removed.
2. **Given** a deleted paper, **When** the same bytes are captured again, **Then** the paper has the same key and no filing from before the deletion. A kill during that capture leaves either no paper, with the key still counted as removed, or the paper, without filing, with the key no longer counted as removed.
3. **Given** a paper that the export lists and whose PDF is gone, **When** the process is killed at any step of a forget, **Then** after the next start the forget is complete or did not occur.
4. **Given** a collection with subcollections, papers, activity and a saved search that names it, **When** the process is killed at any step of its deletion, **Then** all or none of the related changes are present.
5. **Given** one paper, **When** two processes change its tags and its notes at the same time, **Then** both changes are kept.
6. **Given** a kill at any step of an index export, **When** the program starts again, **Then** the export file is the complete old one or the complete new one, and the filing and the removed keys agree with it after the next export.
7. **Given** a tag, a note, a collection membership or a reading position that names a PDF that does not exist, **When** it is submitted, **Then** the answer and the stored records are the same as before this feature.

### User Story 2 - The upgrade keeps each record (Priority: P1)

The user starts the new version on a data directory in the JSON format.

**Independent Test**: Populate a data directory with the version before this feature, start the new version, and compare the library, the filing, the sessions, the removed keys and the PDF bytes.

**Acceptance Scenarios**:

1. **Given** `organization.json`, `removed.json` and `reading-sessions.json`, **When** the first program opens the directory, **Then** each collection, tag, note, reading state, saved search, activity entry, mirror, source check, Zotero record, session and removed key is equal to its JSON record, with the same ids, times and order, and the original files are in `legacy-records/` with their original bytes.
2. **Given** a session whose paper was deleted or sent, **When** the directory is imported, **Then** the session stays in the session listing and in the export.
3. **Given** a JSON file that is not valid JSON or fails its schema, **When** the program starts, **Then** it stops with the name of the file and the reason, creates no database and changes no file; after the user corrects the file the start succeeds.
4. **Given** a deletion, a source replacement or an extraction publication that the version before this feature did not finish, **When** the directory is imported, **Then** the operation is finished or reverted as that version would have done, and a hidden directory that the program cannot classify stays and is named in the library's list of unreadable files.
5. **Given** a kill during the import, **When** the program starts again, **Then** the result is the same as that of an import without a kill.
6. **Given** a JSON record file that appears beside an existing database with other bytes than the imported file, **When** the program starts, **Then** it stops with `legacy records: FILE: differs from the imported file; move it away to start`.

### User Story 3 - A lost database is rebuilt (Priority: P1)

**Acceptance Scenarios**:

1. **Given** PDFs and the index export but no database and no JSON files, **When** the application starts once, **Then** the library has each PDF with its title, provenance and lineage from the file, and its filing and sessions from the export, and the next export still holds them.
2. **Given** `organization.json` moved away and the other JSON files present, **When** the application starts, **Then** the filing comes from the export and the sessions come from `reading-sessions.json`.
3. **Given** no database and an export that fails its schema, where a kind of record must come from it, **When** the application starts, **Then** the start stops with the name of the export and the reason, creates no database and leaves the export as it is; after the correction one start gives the complete filing.
4. **Given** PDFs only, **When** the application starts, **Then** each PDF is in the library with its embedded data and no filing.
5. **Given** a data directory without records, **When** the user runs `import-index FILE`, **Then** the filing and sessions of that file are present; a directory whose filing holds records refuses the import, as before.
6. **Given** a data directory whose `organization.json` holds filing and that has no database, **When** the first command is `import-index FILE`, **Then** the JSON records are imported, the command refuses FILE with its present message, which names the records file `bucket.sqlite`, and the filing is that of `organization.json`.

### User Story 4 - One paper costs one lookup (Priority: P2)

**Acceptance Scenarios**:

1. **Given** many papers, **When** one paper is opened by key, or bytes with an existing original digest are captured, **Then** the program reads the file metadata of that paper only, and no file of another paper. Bytes whose digest has no entry are first compared with the directory listing, so that a PDF that another program added is still found; only added or changed PDFs are read.
2. **Given** a PDF that another program changed, added or removed, **When** the library is listed or that paper is opened, **Then** the answer shows the new state.
3. **Given** a catalog that disagrees with the PDFs although their size, inode and time agree, **When** the user runs `pdf-bucket rebuild-catalog`, **Then** each PDF is read again, the catalog equals what the PDFs say, and the filing does not change. The entry of a promoted paper whose PDF is gone stays, in the listing and in the rebuild, with its key, provenance and lineage, and the paper stays in the missing list.

### User Story 5 - Files change together with their records (Priority: P1)

The replacement of a paper by its arXiv version, an extraction and a deletion change files and records.

**Acceptance Scenarios**:

1. **Given** a source replacement in progress, **When** a client reads the PDF, **Then** the bytes, the entity tag and the edition header of each answer describe one version, the old one or the new one.
2. **Given** a kill at any step of a source replacement or an extraction publication, **When** the program starts again, **Then** the paper has the complete old files with the old records or the complete new files with the new records, and no hidden working directory of that operation stays.
3. **Given** a PDF that another program changes while a replacement is prepared, **When** the replacement publishes, **Then** it fails and the other program's bytes stay.
4. **Given** a user file in a paper directory, **When** any of these operations runs, **Then** the file keeps its bytes.

### User Story 6 - Reading needs no citation service (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a PDF without identifiers and without embedded metadata, and a metadata service that does not answer, **When** the user captures it, **Then** the reader opens it, serves its bytes and accepts a collection and a tag before the service answers.
2. **Given** the same paper, **When** the service answers that it cannot identify it, **Then** the paper stays readable and Zotero has received no write.

### Edge Cases

- Two processes write at the same time: one waits for the other, and both changes are kept.
- A disk without free space during a change: the request fails with its reason, and the records are as before the request.
- A database of a later schema version stops the start with a message; the program does not change it.
- A collection membership, saved search rule or activity entry in a JSON file can name a collection that no longer exists. The import keeps such a record as it is.
- A paper that lost its PDF outside the program keeps its filing and is in the missing list, as before.

## Requirements

### Functional Requirements

- **FR-001**: The store MUST keep collections, membership, tags, notes, reading state, source checks, mirrors, saved searches, preferences, activity, Zotero records, reading sessions, removed keys, the PDF catalog and the state of unfinished file operations in one relational database in the data directory. (Issue item 1, item 2, item 5)
- **FR-002**: Related record changes of one operation MUST be one transaction. (Item 1)
- **FR-003**: Each HTTP route, command and stable id MUST keep its request, its answer and its meaning. The one change of the contract is the name of the settings field that gives the path of the records file. (Item 1)
- **FR-004**: A lookup by key or by original digest MUST use a database index and MUST NOT read the files of other papers. (Item 2)
- **FR-005**: The library listing MUST reconcile the catalog with files that another program added, changed or removed, and `pdf-bucket rebuild-catalog` MUST rebuild the catalog from the PDFs. Both MUST keep the entry of a promoted paper whose PDF is gone, because that entry is the record of its key and lineage. (Item 2, item 4)
- **FR-006**: The first program that opens a directory without a database MUST import the JSON records and unfinished operations in the transaction that creates the database. The original files MUST be kept. A file that cannot be imported MUST stop the start with its name and the reason. (Item 3)
- **FR-007**: That program MUST take the filing from `organization.json`, else from the index export, and the sessions from `reading-sessions.json`, else from the index export; the export that `import-index` reads is the file that it is given. When the JSON records hold filing, `import-index` MUST refuse the file and MUST change no filing. (Item 3)
- **FR-008**: The index export MUST keep version 3 and its line order; an export MUST show one state of the records. (Item 3; comment from #69)
- **FR-009**: The PDF MUST stay at `KEY/KEY.pdf` and its extraction beside it, with the embedded provenance and lineage. The program MUST NOT need the database to say which file a direct reader should open. (Item 4; constitution I; comment from #69)
- **FR-010**: Explicit Send to Zotero MUST stay the only operation that writes Zotero. (Item 4)
- **FR-011**: A file operation MUST commit its intent in the database before it changes files, and its record changes in one transaction. For a removal and a replacement that transaction also removes the intent. For an extraction it marks the intent as committed, and the intent goes when the replaced files are in the trash. The next start MUST finish or revert an operation whose intent is present. Removal, source replacement and extraction publication are the only such operations. (Item 5)
- **FR-012**: The whole-document writer, the filing lock's record protocol, the separate tombstone file, the in-memory record index and the recovery that infers record state from hidden directory names MUST be deleted. Only the import of FR-006 reads those names, once. (Item 6)
- **FR-013**: A reading session MUST NOT depend on the present paper: no deletion, send or replacement removes or changes it. (Comment from #70)

### Interfaces

The feature adds no screen and changes no screen. The library, the reader, the inspector and the capture page show the same elements and states as before.

| Interface | Content |
| --- | --- |
| Start that cannot import | The program exits with a failure status and writes one line to standard error: `legacy records: FILE: REASON` for a JSON record file, `index export: FILE: REASON` for the export. FILE is the absolute path. REASON is the JSON or schema error. The present prefix `pdf-bucket: ` of each error line stays. The desktop application shows the same text on its present page for a failed start. |
| Start on a later schema version | The program exits with a failure status, writes `FILE: schema version N is later than version 1 of this program` to standard error, where FILE is the absolute path of `bucket.sqlite`, and changes nothing. |
| `pdf-bucket rebuild-catalog` | Reads each PDF again and prints `catalogued N items`. Each PDF that it cannot read is one line on standard error, `KEY: REASON`, and gives a failure status after all others are catalogued. |
| `GET /api/settings` | The field `organizationFile` becomes `recordsFile`: the absolute path of `bucket.sqlite`. No screen reads this field. |
| `DATA/bucket.sqlite` | The records. The files `bucket.sqlite-wal` and `bucket.sqlite-shm` beside it belong to it while it is open. |
| `DATA/legacy-records/` | The imported JSON files, with their names and bytes. The program does not read them again. |

### Key Entities

- **Paper**: a key, its PDF and its extraction. The PDF is the authority for its provenance and lineage.
- **Filing**: what the user recorded about a paper. The database is its authority.
- **Catalog entry**: what a PDF said when it was last read, with the file identity at that time. It is derived from the PDF. The entry of a promoted paper whose PDF is gone is not derivable; it stays until the paper is restored, deleted or forgotten.
- **Reading session**: one reading of a paper, with a copy of the paper's title, authors, year, abstract and PDF URL.
- **Removed key**: a key that the user deleted, sent or forgot. A new capture withdraws it, and so does a written export that no longer lists it.
- **File operation**: the intent of a removal, a replacement or an extraction publication that is not finished.

## Decisions

| Question | Decision | Source |
| --- | --- | --- |
| Is there a migration, although the general rule excludes migrations? | Yes, one import at the first open. The issue requires it by name. After the import no code reads or writes the JSON files as a store. | Issue item 3 |
| Are PDFs in the database? | No. | Issue item 4; comment from #69 |
| How are existing files treated on failure? | The start stops; nothing is omitted and nothing changes. | Issue item 3 |
| Where is the boundary between a commit and a file change? | FR-011. The commit of the record change is the last step; for a removal and a replacement the file change comes first and recovery reads the files to decide; for an extraction the commit decides. | Issue item 5 |

## Design rationale and prior art

| Source, read 2026-12-23 | Behaviour used here |
| --- | --- |
| [Zotero data directory](https://www.zotero.org/support/zotero_data) | One SQLite database holds the records; `storage/` holds one directory of ordinary files for each attachment. |
| [calibre `calibredb restore_database`](https://manual.calibre-ebook.com/generated/en/calibredb.html) | The database can be rebuilt from metadata beside each book and a backup of the preferences. |
| [SQLite atomic commit](https://www.sqlite.org/atomiccommit.html) | After an interruption a transaction is complete or had no effect. |
| [SQLite transactions](https://www.sqlite.org/lang_transaction.html) | An immediate transaction takes the write lock before its first read, so no other process changes what it read. |
| [SQLite WAL](https://www.sqlite.org/wal.html) | A reader sees one state while another process writes. All processes are on one host. |
| [Internal and external BLOBs](https://www.sqlite.org/intern-v-extern-blob.html) | Large files read faster from the file system. |

The design is that of Zotero and calibre: a database for the records, and ordinary files for the papers. Three other designs were compared and rejected:

- PDFs in the database: the direct path `KEY/KEY.pdf` is lost.
- Immutable PDF versions with an active-version pointer in the database: a program that opens the path does not read the pointer.
- The JSON files with a journal: a hand-written transaction system, without an index, that still rewrites the complete document for one change.

## Success Criteria

- **SC-001**: For each kill point of User Stories 1, 2 and 5, the reopened store equals the state before or the state after the operation.
- **SC-002**: A populated store of the version before this feature and the same store after the import give equal library, session and export answers.
- **SC-003**: With a store of many papers, opening one paper reads no other paper's file.
- **SC-004**: The complete acceptance suite passes in CI on the landed revision.

## Assumptions

- One user on one machine; the data directory is on a local file system.
- A copy of the data directory is made while the bucket is stopped, or includes the database's companion files.
