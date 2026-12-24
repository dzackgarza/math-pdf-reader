# Python Subprocess Contract

`pdfbucket COMMAND` prints one JSON document on its standard output. This contract gives the
source of the shape of each document, the way each language gets it, and the answer for a value
that the shape refuses. The work is [issue #72](https://github.com/dzackgarza/math-pdf-reader/issues/72).

## One source

The Zod schemas in `src/contract` are the only authored definition of the documents. Zod's native
JSON Schema function prints all of them as one linked export, and two projections read that export.

| Consumer | Projection | Generator | Result |
| --- | --- | --- | --- |
| Web client, extension, tests | none | none | The Zod schemas |
| Rust server | `scripts/contract-schema.ts` | typify, in `server/build.rs` | `$OUT_DIR/contract.rs` and `$OUT_DIR/contract-schema.json` |
| Python commands | `scripts/python-wire-schema.ts` | datamodel-code-generator, configured in `pyproject.toml` | `src/pdfbucket/wire.py`, committed |

No Python file repeats a field, an enum value or a constraint of these documents.

### Rust projection

typify needs four rewrites. They stay in the Rust projection, and Python does not get them.

- A URL or a date-time keeps its `format` and loses its `pattern`. typify makes a new string type
  for each patterned field. The crate maps the date-time format to one type, `Timestamp`, which
  keeps the text that it was given.
- A `const` becomes an `enum` with one value, which typify types as an enum and not as `String`.
- A record whose keys are an enum becomes an object with those properties, because Zod requires
  each key.
- Each nested enum or object gets a `title` with its path. typify names a nested type from its
  property only, and merges two types with one name.

The names `ItemTitle`, `Read`, `Unreadable` and `ReadOutcome` stay inline in this projection. The
Rust types and the schema document therefore do not change with this contract.

typify drops array and number limits
([typify#169](https://github.com/oxidecomputer/typify/issues/169)), so the build also writes the
schema document, and `server/src/contract.rs` checks request bodies and stored files against it
before it types them. `MIN_PAGE_SECONDS` comes from the same document. The build gives the record of
a successful read a `Box`, which keeps error values small and does not change the JSON.

### Python projection

The projection selects the definitions that the three printed documents need:

| Document | Command |
| --- | --- |
| `ReadOutcomeList` | `read`: one outcome for each path, in the order of the paths |
| `StoreFailure` | each command that cannot do its work, with exit status 3 |
| `GuessMetadataResult` | `guess-metadata` |

It makes two rewrites, because a generator default would change the meaning:

- A URL names the Python type `pdfbucket.scalars.ExactUrl`, which checks the URL and keeps its text.
  The default type, `AnyUrl`, writes a normalized URL.
- `\d` in a pattern becomes `[0-9]`. In JavaScript `\d` is an ASCII digit. In the regular
  expressions of Pydantic it is a digit of any script.

The generator settings give frozen models that forbid unknown fields, take the JSON name or the
Python name of a field, use `Literal` for each enum, use strict integers, and have no default for a
nullable field. A caller therefore gives `status` and each null explicitly.

`src/pdfbucket/scalars.py` is the only authored Python code of the shapes.

## Values

A URL and a timestamp are the exact text that the capture gave. No consumer rewrites them.

| Field | Rule |
| --- | --- |
| `Provenance.pdf_url` | A URL of any scheme. A local import has a `file:` URL. |
| `SourceLineage.discoveredSourceUrl` | A URL with the scheme `http` or `https`, in uppercase or lowercase letters, and `//` |
| `captured_at`, `promotedAt` | `YYYY-MM-DDThh:mm:ss`, an optional decimal fraction, then `Z` or an offset with a colon |

`src/contract/library.ts` states the http(s) rule in two options of one `z.url()`. Zod checks
`protocol`, which does not reach the JSON Schema. `pattern` reaches the JSON Schema, which has no
flag for the letter case, and Zod does not check it. The fixture cases below fail if the two differ.

### Differences between the consumers

`tests/fixtures/wire-contract.json` holds each case with the verdict of each consumer. Where the
verdicts differ, the case names the reason.

| Value | Zod | Python | Rust subprocess reader |
| --- | --- | --- | --- |
| A space before or after a URL | accepts, and removes the space | accepts in `pdf_url` and keeps it; refuses before a lineage URL | accepts and keeps it |
| A tab or a line break in a URL | accepts, and removes it | accepts and keeps it | accepts and keeps it |
| A string that is not a URL, or a lineage URL that is not http(s) | refuses | refuses | accepts: typify types a URL as a string |
| `2.0` for an integer | accepts | refuses | refuses |
| A date-time with a space for `T`, or with a lowercase `t` or `z` | refuses | refuses | accepts the forms that RFC 3339 permits |

The Python commands make each document that the server reads, so the values that only Rust accepts
do not reach it.

## Refused values

| Situation | Answer |
| --- | --- |
| A command gets text for an option, and the rule refuses it | Exit status 3 and a `StoreFailure` with the kind `invalid_metadata`. The command writes no output file. |
| A stored PDF already holds such a value | `read` reports that file as `unreadable` with the reason, in its place in the order. It reports the other files as usual. The PDF does not change. |

The argument parser refuses a title source or a year of the wrong form before a command starts. That
usage error keeps its message on standard error and its exit status 1.

Commands before this contract accepted more ISO 8601 forms and URLs of any scheme in a lineage. Only a
person who used the commands directly can have such a PDF: the server writes `Z` timestamps and
arXiv `https` addresses. A repair at read time would replace provenance with a value that the
capture did not record. Success would give the server or the web client a document that its own
schema refuses: Rust refuses the offset `+0000` and then the complete answer, and Zod refuses both.
A timestamp with no offset was refused before and is refused now.

The document-information value of a year is text. `src/pdfbucket/provenance.py` converts it to an
integer before it makes the record.

## Inferred metadata

The output model of the inference is a subclass of the generated `MetadataGuess`. It adds only the
rules of an inference: strict types, removal of outer space, the years 1000 to 2100, and the refusal
of placeholder text and of Unicode escape codes. The printed `GuessMetadataResult` is the generated
model. The JSON Schema that the providers get is the same as before.

## Freshness

| Step | What it does |
| --- | --- |
| `just test-prepare` | Writes `wire.py` again when a schema, a generator or its configuration changed |
| `just test-commit`, `just test-ci` | After the preparation, fail when `wire.py` differs from the staged or checked-out file |
| `scripts/provision.sh` | Writes `wire.py` before it takes the source hash, then builds the app and the wheel |

The wheel holds `wire.py`. The installed app needs no Bun and no generator.

## Proof

| Obligation | Check |
| --- | --- |
| The stated verdict in the three languages, exact text, JSON names and nulls, for valid and invalid URLs, timestamps, SHA-256 values, non-empty texts and page counts, unknown fields, null and missing nullable fields, each title source, each failure kind, and read and unreadable outcomes | `tests/fixtures/wire-contract.json`, read by `tests/wire-contract.test.ts`, `tests/test_wire_contract.py` and `server/tests/wire_contract.rs` |
| A field and an enum value of a temporary schema reach both generated consumers | `tests/contract_propagation.py`, on a copy of the sources, with the generation commands of the repository |
| A stale `wire.py` cannot ship | `tests/contract_propagation.py` shows that the preparation sees a changed schema and a changed `wire.py`; the hook and CI compare the file. `just test-ci` runs this file by name |
| Refused values at the commands and in stored PDFs | `tests/python-wire.test.ts` |
| Capture, capture of a PDF of another bucket, readback, edits, lineage, a read of several files, a PDF without provenance, stored PDFs of commit e96cce8 | `tests/python-wire.test.ts`, `tests/test_titles.py` and the server suites, with the real commands |
| Inferred metadata: concrete values, refused provider output, fallback, recorded result | `tests/test_guess_metadata.py`, and `tests/server-guesses.test.ts`, which runs the server and the command against `tests/chat_completions.py`: a local server that checks each request and answer against the published types of the chat-completions API |
| The wheel runs with no Bun and no generator | `tests/contract_propagation.py` builds the wheel, installs it without development dependencies and runs `read` |
