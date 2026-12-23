use std::collections::BTreeMap;
use std::os::unix::fs::MetadataExt;

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction};
use serde::{Deserialize, Serialize};

use crate::contract::{PdfRecord, SourceLineage};
use crate::error::{AppError, AppResult};
use crate::layout::Key;
use crate::organization::{column, text_column};

#[derive(Clone)]
pub enum FileRead {
    Read(Box<PdfRecord>),
    Unreadable(String),
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Signature {
    inode: i64,
    size: i64,
    modified_ns: i64,
}

impl Signature {
    pub fn of(metadata: &std::fs::Metadata) -> Self {
        Self {
            inode: metadata.ino().cast_signed(),
            size: metadata.size().cast_signed(),
            modified_ns: metadata
                .mtime()
                .wrapping_mul(1_000_000_000)
                .wrapping_add(metadata.mtime_nsec()),
        }
    }

    pub fn size(&self) -> u64 {
        self.size.cast_unsigned()
    }
}

pub struct Entry {
    pub signature: Signature,
    pub read: FileRead,
}

struct Stored {
    signature: Signature,
    record: Option<String>,
    reason: Option<String>,
}

fn stored(row: &Row<'_>) -> rusqlite::Result<Stored> {
    Ok(Stored {
        signature: Signature {
            inode: row.get("inode")?,
            size: row.get("size")?,
            modified_ns: row.get("modified_ns")?,
        },
        record: row.get("record")?,
        reason: row.get("reason")?,
    })
}

fn entry_of(stored: Stored) -> AppResult<Entry> {
    let read = match (stored.record, stored.reason) {
        (Some(record), _) => FileRead::Read(Box::new(column(&record)?)),
        (None, Some(reason)) => FileRead::Unreadable(reason),
        (None, None) => {
            return Err(AppError::internal(
                "a catalog row has no record and no reason",
            ))
        }
    };
    Ok(Entry {
        signature: stored.signature,
        read,
    })
}

pub fn entry(connection: &Connection, key: &Key) -> AppResult<Option<Entry>> {
    connection
        .query_row(
            "SELECT inode, size, modified_ns, record, reason FROM catalog WHERE item = ?1",
            [key.as_str()],
            stored,
        )
        .optional()?
        .map(entry_of)
        .transpose()
}

pub fn entries(connection: &Connection) -> AppResult<BTreeMap<Key, Entry>> {
    let rows = connection
        .prepare("SELECT item, inode, size, modified_ns, record, reason FROM catalog")?
        .query_map([], |row| Ok((row.get::<_, String>("item")?, stored(row)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter()
        .map(|(item, stored)| {
            let key = Key::parse(&item).ok_or_else(|| {
                AppError::internal(format!("the catalog lists {item:?}, which is no store key"))
            })?;
            Ok((key, entry_of(stored)?))
        })
        .collect()
}

pub fn record(transaction: &Transaction<'_>, key: &Key, entry: &Entry) -> AppResult<()> {
    let (record, reason) = match &entry.read {
        FileRead::Read(record) => (Some(record), None),
        FileRead::Unreadable(reason) => (None, Some(reason)),
    };
    transaction.execute(
        "INSERT OR REPLACE INTO catalog
             (item, inode, size, modified_ns, original_sha256, lineage_original, record, reason)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            key.as_str(),
            entry.signature.inode,
            entry.signature.size,
            entry.signature.modified_ns,
            record.map(|record| record.provenance.original_sha256.as_str()),
            record
                .and_then(|record| record.source_lineage.as_ref())
                .map(|lineage| lineage.original_key.as_str()),
            record.map(text_column).transpose()?,
            reason,
        ],
    )?;
    Ok(())
}

pub fn forget(transaction: &Transaction<'_>, key: &str) -> AppResult<()> {
    transaction.execute("DELETE FROM catalog WHERE item = ?1", [key])?;
    Ok(())
}

pub fn unclassified_directories(connection: &Connection) -> AppResult<Vec<(String, String)>> {
    Ok(connection
        .prepare("SELECT name, reason FROM unclassified_directories ORDER BY name")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?)
}

pub fn holders(connection: &Connection, original_sha256: &str) -> AppResult<Vec<String>> {
    Ok(connection
        .prepare("SELECT item FROM catalog WHERE original_sha256 = ?1 ORDER BY item")?
        .query_map([original_sha256], |row| row.get(0))?
        .collect::<Result<_, _>>()?)
}

pub fn promotions(connection: &Connection, original_key: &Key) -> AppResult<Vec<SourceLineage>> {
    let records = connection
        .prepare("SELECT record FROM catalog WHERE lineage_original = ?1 ORDER BY item")?
        .query_map([original_key.as_str()], |row| row.get(0))?
        .collect::<Result<Vec<String>, _>>()?;
    let mut lineages = Vec::new();
    for text in records {
        let record: PdfRecord = column(&text)?;
        lineages.extend(record.source_lineage);
    }
    Ok(lineages)
}

pub fn edition(
    connection: &Connection,
    key: &Key,
    signature: &Signature,
) -> AppResult<Option<String>> {
    Ok(connection
        .query_row(
            "SELECT edition_sha256 FROM catalog
             WHERE item = ?1 AND inode = ?2 AND size = ?3 AND modified_ns = ?4",
            params![
                key.as_str(),
                signature.inode,
                signature.size,
                signature.modified_ns
            ],
            |row| row.get(0),
        )
        .optional()?
        .flatten())
}

pub fn record_edition(
    transaction: &Transaction<'_>,
    key: &Key,
    signature: &Signature,
    sha256: &str,
) -> AppResult<()> {
    transaction.execute(
        "UPDATE catalog SET edition_sha256 = ?5
         WHERE item = ?1 AND inode = ?2 AND size = ?3 AND modified_ns = ?4",
        params![
            key.as_str(),
            signature.inode,
            signature.size,
            signature.modified_ns,
            sha256
        ],
    )?;
    Ok(())
}
