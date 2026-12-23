CREATE TABLE preferences (
    single INTEGER PRIMARY KEY CHECK (single = 1),
    value TEXT NOT NULL
) STRICT;

CREATE TABLE collections (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL UNIQUE,
    name TEXT NOT NULL,
    parent TEXT,
    description TEXT NOT NULL,
    pinned INTEGER NOT NULL,
    keep_offline INTEGER NOT NULL
) STRICT;

CREATE INDEX collections_parent ON collections (parent);

CREATE TABLE saved_searches (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL UNIQUE,
    name TEXT NOT NULL,
    match TEXT NOT NULL,
    rules TEXT NOT NULL
) STRICT;

CREATE TABLE filings (
    item TEXT PRIMARY KEY,
    modified_at TEXT NOT NULL,
    reading TEXT NOT NULL,
    source_check TEXT NOT NULL,
    source_lineage TEXT
) STRICT;

CREATE TABLE filing_tags (
    item TEXT NOT NULL REFERENCES filings (item) ON DELETE CASCADE,
    value TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (item, value)
) STRICT;

CREATE INDEX filing_tags_value ON filing_tags (value);

CREATE TABLE filing_collections (
    item TEXT NOT NULL REFERENCES filings (item) ON DELETE CASCADE,
    value TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (item, value)
) STRICT;

CREATE INDEX filing_collections_value ON filing_collections (value);

CREATE TABLE notes (
    item TEXT NOT NULL REFERENCES filings (item) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    id TEXT NOT NULL,
    note TEXT NOT NULL,
    date_added TEXT NOT NULL,
    date_modified TEXT NOT NULL,
    PRIMARY KEY (item, position),
    UNIQUE (item, id)
) STRICT;

CREATE TABLE mirrors (
    item TEXT NOT NULL REFERENCES filings (item) ON DELETE CASCADE,
    url TEXT NOT NULL,
    position INTEGER NOT NULL,
    source_check TEXT NOT NULL,
    PRIMARY KEY (item, url)
) STRICT;

CREATE TABLE zotero_records (
    item TEXT PRIMARY KEY REFERENCES filings (item) ON DELETE CASCADE,
    record TEXT NOT NULL
) STRICT;

CREATE TABLE activity (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    entry TEXT NOT NULL
) STRICT;

CREATE TABLE reading_sessions (
    id TEXT PRIMARY KEY,
    sequence INTEGER NOT NULL UNIQUE,
    session TEXT NOT NULL
) STRICT;

CREATE TABLE removed_keys (
    item TEXT PRIMARY KEY
) STRICT;

CREATE TABLE catalog (
    item TEXT PRIMARY KEY,
    inode INTEGER NOT NULL,
    size INTEGER NOT NULL,
    modified_ns INTEGER NOT NULL,
    original_sha256 TEXT,
    edition_sha256 TEXT,
    lineage_original TEXT,
    record TEXT,
    reason TEXT,
    CHECK ((record IS NULL) <> (reason IS NULL))
) STRICT;

CREATE INDEX catalog_original_sha256 ON catalog (original_sha256);
CREATE INDEX catalog_lineage_original ON catalog (lineage_original);

CREATE TABLE publications (
    item TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('prepared', 'committed')),
    operation TEXT NOT NULL
) STRICT;

CREATE TABLE legacy_imports (
    file TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    imported_at TEXT NOT NULL
) STRICT;

CREATE TABLE unclassified_directories (
    name TEXT PRIMARY KEY,
    reason TEXT NOT NULL
) STRICT;
