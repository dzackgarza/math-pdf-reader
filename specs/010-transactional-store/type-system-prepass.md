# Type-system pre-pass: Transactional store

## Scope and words

Source: [issue #68](https://github.com/dzackgarza/math-pdf-reader/issues/68) and [spec.md](spec.md). Boundary: `server/src`, the contract field `recordsFile`, tests. Contexts: records (filing, sessions, removed keys), catalog (derived from PDFs), publication (files). The specification's Key Entities defines the words. *Removed* means removed on purpose; a paper whose PDF was lost is *missing*.

## Types

| Type | Construction | Makes impossible |
| --- | --- | --- |
| `Database` | `Database::new(root, source, python, changed)`; only it holds the connection, and its first use creates or opens the file | a use before the import or the recovery |
| `rusqlite::Transaction` as the parameter of each record function | `Database::write` | a change outside a transaction; two transactions for one action |
| `Publishing` (the held directory lock) | `Database::publishing`, which first recovers the rows of a dead process | a file operation without the lock or over an unfinished one |
| `Operation = Removal \| Replacement \| Extraction` | the row of `publications`; each kind has its own detail | a detail of one kind in a row of another |
| `State = Prepared \| Committed` | the state column | an unknown state: the read fails |
| `Catalogued = Readable(IndexedItem) \| Unreadable(reason)` | the read of one PDF | an unreadable PDF without its reason |
| `Signature` | `fstat` of the opened file | a record of one version joined to the bytes of another |
| contract types | `contract::from_json` at each JSON file and export; the deserialization of the contract type at each JSON column | an invalid stored value that is passed on |

## Boundary

- Pure: repair of a saved search, collection subtree, order-preserving difference, union of sessions.
- Record effects: SQL on a transaction. File effects: the publication functions. Neither calls the other inside a transaction; the caller orders them as [Publication.tla](Publication.tla) states.
- Parsers: the JSON files, the export and the hidden legacy directory names are read only in the import module.
- Errors: `AppError` in requests; the start and the commands print the error and exit with status 1.
- Policies: ids and times come from the present functions. There is no retry rule. Order is the stored position. A write waits for the lock of another process.
- Escape hatches: none. No untyped JSON value, no cast.
- Check: the Rust compiler in `just test-prepare server`; `bun run typecheck` in CI for the contract and tests.

## Examples

| Case | Result |
| --- | --- |
| a filing whose PDF was lost | valid: the paper is missing |
| a removed key with a stored PDF | not valid at rest: the reconciliation withdraws the removal |
| a session of a deleted paper | valid |
| a membership in a collection that is gone, from a JSON file | valid |
| a removed key with a filing and no PDF in the JSON files | the interrupted deletion: the import finishes it |
| a `prepared` row at a start | the operation is recovered before the first request |
