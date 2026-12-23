# Data model: Transactional store

The database is `DATA/bucket.sqlite`, schema version 1. Contract types are those of `src/contract/library.ts`; their schemas stay the validation of each JSON column and of the export.

| Table | Key | Content | Rules |
| --- | --- | --- | --- |
| `preferences` | single row | the preferences object | created with the present defaults |
| `collections` | `id` | position, name, parent, description, pin, Keep offline | the listing keeps the position order |
| `saved_searches` | `id` | position, name, match, rules | deletion of a collection repairs the rules in the same transaction |
| `filings` | `item` | `modified_at`, reading state, source check, source lineage | an absent row means no filing |
| `filing_tags`, `filing_collections` | `item`, value | position | order kept; no duplicate; indexed by value |
| `notes` | `item`, position | id, text, times | order kept; the id is unique within its paper |
| `mirrors` | `item`, `url` | position, source check | order kept |
| `zotero_records` | `item` | the Zotero link and its steps | |
| `activity` | sequence | the entry | only the newest entries that the contract limit permits stay |
| `reading_sessions` | `id` | sequence, session with its paper snapshot | no reference to a paper; an update moves the session to the end |
| `removed_keys` | `item` | | a stored PDF and a removed key exclude each other after each reconciliation |
| `catalog` | `item` | inode, size, modification time, original SHA-256, edition SHA-256, preferred-source lineage, the record read from the PDF or the reason that it is not readable | derived, except the row of a promoted paper whose PDF is gone, which the listing and `rebuild-catalog` keep; indexed by original SHA-256 and by the original key of the lineage |
| `publications` | `item` | state (prepared, committed), operation: the kind (removal, replacement, extraction) with the hidden directory and the other data of that kind | one unfinished operation for each paper |
| `legacy_imports` | `file` | SHA-256, time of the import | the JSON files and the completed promotion directories that the creating transaction read; for a directory the SHA-256 is that of its PDF |
| `unclassified_directories` | `name` | the reason | the hidden operation directories of the previous version that the import could not classify; the library names each one as unreadable while it is in the directory |

Deletion of a filing deletes its tags, membership, notes, mirrors and Zotero record (`ON DELETE CASCADE` from `filings`). It does not touch `reading_sessions` or `activity`.

## Authority

| Datum | Authority | Rebuilt from |
| --- | --- | --- |
| Filing, sessions, removed keys | database | index export |
| Provenance, original digest, lineage of a stored PDF | the PDF | |
| Catalog | the PDFs | listing, one paper's read, `rebuild-catalog` |
| Record of a promoted paper whose PDF is gone | the catalog row, which stays for a promoted paper; the import fills it from the completed promotion directory of the previous version | index export |
| Extraction presence | the files in `KEY/` | |

## Publication protocol

[Publication.tla](Publication.tla) models the states of a `publications` row, the file steps, a kill at each step and the recovery. `Publication.cfg` checks that without an unfinished operation the files and the records are both old or both new, that the replaced bytes stay in place or go to the trash, that a key counts as removed only after its PDF is gone, and that each operation ends.

## Creation

The creating transaction holds the schema, the imported records and the recovered operations. The sources are read and validated before the database file exists. A file with schema version 0 counts as not created. Each JSON original and each completed promotion directory moves to `legacy-records/` after the commit; a JSON original that is still in place at a later start and has the recorded digest is moved then, and so is a promotion directory with a recorded name.
