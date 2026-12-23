use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension, Transaction};

use crate::contract::{
    from_json, Contract, IndexExport, Organization, RemovedKeys, Sessions, Timestamp,
};
use crate::error::{AppError, AppResult};
use crate::layout::{self, Key};
use crate::organization::{empty_organization, insert_organization, record_removed, unfiled};
use crate::sessions::insert_sessions;
use crate::sources::sha256;

const ORGANIZATION: &str = "organization.json";
const SESSIONS: &str = "reading-sessions.json";
const REMOVED: &str = "removed.json";
const FILES: [&str; 3] = [ORGANIZATION, SESSIONS, REMOVED];
const IMPORTED: &str = "legacy-records";

pub enum Source {
    Export(PathBuf),
    Import(PathBuf),
}

struct Document<T> {
    value: T,
    sha256: String,
}

pub struct Records {
    organization: Option<Document<Organization>>,
    sessions: Option<Document<Sessions>>,
    removed: Option<Document<RemovedKeys>>,
    export: Option<(PathBuf, IndexExport)>,
}

fn records_error(file: &Path, reason: impl std::fmt::Display) -> AppError {
    AppError::internal(format!("legacy records: {}: {reason}", file.display()))
}

fn export_error(file: &Path, reason: impl std::fmt::Display) -> AppError {
    AppError::internal(format!("index export: {}: {reason}", file.display()))
}

fn bytes(file: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(file) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn document<T: Contract>(root: &Path, name: &str) -> AppResult<Option<Document<T>>> {
    let file = root.join(name);
    let Some(text) = bytes(&file).map_err(|error| records_error(&file, error))? else {
        return Ok(None);
    };
    Ok(Some(Document {
        value: from_json(&text).map_err(|error| records_error(&file, error))?,
        sha256: sha256(&text),
    }))
}

fn export(file: &Path) -> AppResult<Option<(PathBuf, IndexExport)>> {
    let Some(text) = bytes(file).map_err(|error| export_error(file, error))? else {
        return Ok(None);
    };
    let index = from_json(&text).map_err(|error| export_error(file, error))?;
    Ok(Some((file.to_path_buf(), index)))
}

pub fn present(root: &Path) -> AppResult<bool> {
    for name in FILES {
        if root.join(name).try_exists()? {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn read(root: &Path, source: &Source) -> AppResult<Records> {
    let organization = document(root, ORGANIZATION)?;
    let sessions = document(root, SESSIONS)?;
    let removed = document(root, REMOVED)?;
    let export = match source {
        Source::Export(file) if organization.is_none() || sessions.is_none() => export(file)?,
        Source::Import(file) if organization.is_none() => export(file)?,
        _ => None,
    };
    Ok(Records {
        organization,
        sessions,
        removed,
        export,
    })
}

impl Records {
    pub fn filing_from_export(&self) -> bool {
        self.organization.is_none() && self.export.is_some()
    }
}

pub fn exported_filing(index: &IndexExport) -> Organization {
    Organization {
        collections: index.collections.clone(),
        saved_searches: index.saved_searches.clone(),
        activity: index.activity.clone(),
        preferences: index.preferences.clone(),
        items: index
            .items
            .iter()
            .filter(|item| item.filing != unfiled(&item.provenance.captured_at))
            .map(|item| (item.key.clone(), item.filing.clone()))
            .collect::<BTreeMap<_, _>>(),
        ..empty_organization()
    }
}

pub fn import(transaction: &Transaction<'_>, root: &Path, records: &Records) -> AppResult<()> {
    match (&records.organization, &records.export) {
        (Some(organization), _) => insert_organization(transaction, &organization.value)
            .map_err(|error| records_error(&root.join(ORGANIZATION), error))?,
        (None, Some((file, index))) => insert_organization(transaction, &exported_filing(index))
            .map_err(|error| export_error(file, error))?,
        (None, None) => insert_organization(transaction, &empty_organization())?,
    }
    match (&records.sessions, &records.export) {
        (Some(sessions), _) => insert_sessions(transaction, &sessions.value.sessions)
            .map_err(|error| records_error(&root.join(SESSIONS), error))?,
        (None, Some((file, index))) => insert_sessions(transaction, &index.sessions)
            .map_err(|error| export_error(file, error))?,
        (None, None) => {}
    }
    if let Some(removed) = &records.removed {
        for key in &removed.value.keys {
            finish_removal(transaction, root, key)
                .map_err(|error| records_error(&root.join(REMOVED), error))?;
        }
    }
    let now = Timestamp::now();
    for (name, digest) in [
        (
            ORGANIZATION,
            records.organization.as_ref().map(|read| &read.sha256),
        ),
        (SESSIONS, records.sessions.as_ref().map(|read| &read.sha256)),
        (REMOVED, records.removed.as_ref().map(|read| &read.sha256)),
    ] {
        if let Some(digest) = digest {
            transaction.execute(
                "INSERT INTO legacy_imports (file, sha256, imported_at) VALUES (?1, ?2, ?3)",
                params![name, digest, now.as_str()],
            )?;
        }
    }
    Ok(())
}

fn finish_removal(transaction: &Transaction<'_>, root: &Path, key: &str) -> AppResult<()> {
    let stored = match Key::parse(key) {
        Some(key) => layout::pdf_path(root, &key).try_exists()?,
        None => false,
    };
    if stored {
        return Ok(());
    }
    record_removed(transaction, key)
}

pub fn retire(root: &Path, connection: &Connection) -> AppResult<()> {
    let imported = root.join(IMPORTED);
    let mut moves = Vec::new();
    for name in FILES {
        let file = root.join(name);
        let Some(text) = bytes(&file).map_err(|error| records_error(&file, error))? else {
            continue;
        };
        let recorded: Option<String> = connection
            .query_row(
                "SELECT sha256 FROM legacy_imports WHERE file = ?1",
                [name],
                |row| row.get(0),
            )
            .optional()?;
        if recorded.as_deref() != Some(sha256(&text).as_str()) {
            return Err(records_error(
                &file,
                "differs from the imported file; move it away to start",
            ));
        }
        moves.push((file, imported.join(name)));
    }
    if moves.is_empty() {
        return Ok(());
    }
    std::fs::create_dir_all(&imported)?;
    for (file, target) in moves {
        std::fs::rename(&file, target).map_err(|error| records_error(&file, error))?;
    }
    std::fs::File::open(&imported)?.sync_all()?;
    std::fs::File::open(root)?.sync_all()?;
    Ok(())
}
