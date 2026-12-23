# Research: Transactional store

Read 2026-12-23. The specification's *Design rationale and prior art* gives the comparison of whole designs. This file records the implementation choices.

| Decision | Rationale | Alternatives |
| --- | --- | --- |
| `rusqlite` 0.43 with the feature `bundled` | It is the thin binding of SQLite: transactions, prepared statements, `busy_timeout` and pragmas. The bundled library gives one version on each host. | `sqlx`: asynchronous pool and compile-time queries that need a database at build time; the store has one writer. An ORM: hides the statements that the issue asks to be coherent. |
| One connection behind a mutex, used on blocking threads | The server has short transactions. SQLite permits one writer in any case. | A pool: no measured need. |
| `BEGIN IMMEDIATE` for each change, WAL journal, `synchronous=FULL` | The write lock is taken before the first read, so a check and its change are one step for all processes. `FULL` keeps a committed change after a power loss, as the present fsync does. | Deferred transactions: the check can be stale. `NORMAL`: loses the last commits after a power loss. |
| Schema version in `PRAGMA user_version` | It is a field of the file header and changes in the transaction. | A version table: one more table for one number. |
| Reading state, source check, session snapshot and catalog record as contract JSON in a column | Each is one value that is read and written whole, is validated by its generated contract type, and no query selects by its parts. | A column for each field: repeats the contract without a query that uses it. |
| Collections, tags, membership, notes, mirrors, activity and saved searches as rows | A change touches one of them, and collection deletion and tag queries select by them. | One JSON document for each paper: a change to a tag rewrites the notes. |
| No foreign key from membership, activity or a rule to a collection | A present JSON file can hold an id of a collection that is gone, and the import keeps it (specification, Edge Cases). | Foreign keys: refuse or drop such a record. |
| Advisory lock (`flock`) on the data directory only around file operations | A database transaction cannot stop another process from changing the same PDF. The present lock already does this. The lock guards no record. | A lease row with a time limit: needs a timeout. |
| Publication protocol checked with TLC | It has states and crash transitions; the global rule requires a TLA+ model. | Prose. |

The protocol itself is the write-ahead intent of a journal that SQLite describes for [atomic commit](https://www.sqlite.org/atomiccommit.html), applied to three directory operations. The intent row replaces the hidden-directory markers of the present code; the sequence of file operations stays that of the present code.
