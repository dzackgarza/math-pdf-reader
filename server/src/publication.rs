use std::path::{Path, PathBuf};

use rusqlite::{params, Transaction};
use serde::{Deserialize, Serialize};

use crate::database::{Database, Publishing};
use crate::error::{AppError, AppResult};
use crate::layout::{self, Key};
use crate::organization::{column, record_removed, text_column};
use crate::store::{remove_empty_directory, trash_all};

const REMOVAL: &str = "removal";

#[derive(Serialize, Deserialize)]
pub struct Removal {
    pub paths: Vec<PathBuf>,
    pub directories: Vec<PathBuf>,
}

struct Pending {
    item: String,
    kind: String,
    detail: String,
}

fn intend(transaction: &Transaction<'_>, key: &str, removal: &Removal) -> AppResult<()> {
    transaction.execute(
        "INSERT INTO publications (item, kind, state, detail) VALUES (?1, ?2, 'prepared', ?3)",
        params![key, REMOVAL, text_column(removal)?],
    )?;
    Ok(())
}

fn settle(transaction: &Transaction<'_>, key: &str) -> AppResult<()> {
    transaction.execute("DELETE FROM publications WHERE item = ?1", [key])?;
    Ok(())
}

pub fn remove(
    records: &Database,
    _held: &Publishing<'_>,
    key: &Key,
    removal: &Removal,
) -> AppResult<()> {
    records.transact(|transaction| intend(transaction, key.as_str(), removal))?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_REMOVAL_INTENDED")?;
    let Err(error) = finish_removal(records, key.as_str(), removal) else {
        return Ok(());
    };
    if layout::pdf_path(records.root(), key).try_exists()? {
        records.transact(|transaction| settle(transaction, key.as_str()))?;
    }
    Err(error)
}

pub fn forget(
    records: &Database,
    _held: &Publishing<'_>,
    key: &str,
    removal: &Removal,
) -> AppResult<()> {
    records.transact(|transaction| intend(transaction, key, removal))?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_REMOVAL_INTENDED")?;
    finish_removal(records, key, removal)
}

fn finish_removal(records: &Database, key: &str, removal: &Removal) -> AppResult<()> {
    tokio::task::block_in_place(|| -> AppResult<()> {
        for path in &removal.paths {
            if path.try_exists()? {
                trash_all(vec![path.clone()])?;
            }
        }
        for directory in &removal.directories {
            if directory.try_exists()? {
                remove_empty_directory(directory)?;
            }
        }
        Ok(std::fs::File::open(records.root())?.sync_all()?)
    })?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_REMOVAL_TRASHED")?;
    records.write(|transaction| {
        record_removed(transaction, key)?;
        settle(transaction, key)
    })
}

#[cfg(feature = "arxiv-fixtures")]
fn gate(variable: &str) -> std::io::Result<()> {
    tokio::task::block_in_place(|| crate::store::test_gate(variable))
}

fn stored(root: &Path, key: &str) -> AppResult<bool> {
    Ok(match Key::parse(key) {
        Some(key) => layout::pdf_path(root, &key).try_exists()?,
        None => false,
    })
}

pub fn recover(records: &Database, _held: &Publishing<'_>) -> AppResult<()> {
    let (pending, removed) = records.read(|connection| {
        let pending = connection
            .prepare("SELECT item, kind, detail FROM publications")?
            .query_map([], |row| {
                Ok(Pending {
                    item: row.get(0)?,
                    kind: row.get(1)?,
                    detail: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok((pending, crate::organization::removed_keys(connection)?))
    })?;
    for operation in pending {
        if operation.kind != REMOVAL {
            return Err(AppError::store_failed(format!(
                "{} has an unfinished {} that this program cannot recover",
                operation.item, operation.kind
            )));
        }
        if stored(records.root(), &operation.item)? {
            records.transact(|transaction| settle(transaction, &operation.item))?;
        } else {
            let removal: Removal = column(&operation.detail)?;
            finish_removal(records, &operation.item, &removal)?;
        }
    }
    let mut captured = Vec::new();
    for key in removed {
        if stored(records.root(), &key)? {
            captured.push(key);
        }
    }
    if captured.is_empty() {
        return Ok(());
    }
    records.transact(|transaction| {
        for key in &captured {
            crate::organization::withdraw_removed(transaction, key)?;
        }
        Ok(())
    })
}
