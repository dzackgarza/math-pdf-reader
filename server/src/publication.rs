use std::fs::{self, File};
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use nix::fcntl::{renameat2, RenameFlags, AT_FDCWD};
use rusqlite::{params, Transaction};
use serde::{Deserialize, Serialize};
use tempfile::{TempDir, TempPath};

use crate::catalog::{self, Entry, FileRead, Signature};
use crate::contract::PdfRecord;
use crate::database::{Database, Publishing};
use crate::error::{AppError, AppResult};
use crate::layout::{self, Key};
use crate::organization::{
    add_removed, column, has_own_filing, record_removed, remove_item, stored_filing, text_column,
};
use crate::sources::sha256;
use crate::store::trash_all;

const PREVIOUS: &str = "previous";
const DISPLACED: &str = "displaced";
pub const EXTRACTION_OUTPUT: &str = "output";

#[derive(Clone, Serialize, Deserialize)]
pub struct Linked {
    pub key: String,
    pub directory: String,
    pub sha256: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Replacement {
    pub directory: String,
    pub sha256: String,
    pub signature: Signature,
    pub record: Box<PdfRecord>,
    pub linked: Option<Linked>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Extraction {
    pub directory: String,
    pub backup: PathBuf,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Operation {
    Removal,
    Replacement(Replacement),
    Extraction(Extraction),
}

struct Pending {
    item: String,
    committed: bool,
    operation: String,
}

pub fn transaction_token(key: &str) -> String {
    let encoded = hex::encode(key);
    if ".replacement-".len() + encoded.len() + 1 + 36 <= crate::config::NAME_MAX {
        encoded
    } else {
        sha256(key.as_bytes())
    }
}

pub fn replacement_directory(key: &Key) -> String {
    format!(
        ".replacement-{}-{}",
        transaction_token(key.as_str()),
        uuid::Uuid::new_v4()
    )
}

pub fn intend(transaction: &Transaction<'_>, key: &Key, operation: &Operation) -> AppResult<()> {
    let inserted = transaction.execute(
        "INSERT INTO publications (item, state, operation) VALUES (?1, 'prepared', ?2)
         ON CONFLICT (item) DO NOTHING",
        params![key.as_str(), text_column(operation)?],
    )?;
    if inserted == 0 {
        return Err(AppError::store_failed(format!(
            "an earlier operation on {key} is not finished; the log of the start names the reason"
        )));
    }
    Ok(())
}

pub fn committed(transaction: &Transaction<'_>, key: &Key) -> AppResult<()> {
    transaction.execute(
        "UPDATE publications SET state = 'committed' WHERE item = ?1",
        [key.as_str()],
    )?;
    Ok(())
}

fn settle(transaction: &Transaction<'_>, key: &str) -> AppResult<()> {
    transaction.execute("DELETE FROM publications WHERE item = ?1", [key])?;
    Ok(())
}

#[cfg(feature = "arxiv-fixtures")]
fn gate(variable: &str) -> io::Result<()> {
    tokio::task::block_in_place(|| crate::store::test_gate(variable))
}

fn synced(directory: &Path) -> io::Result<()> {
    File::open(directory)?.sync_all()
}

pub fn remove(records: &Database, _held: &Publishing<'_>, key: &Key) -> AppResult<()> {
    records.transact(|transaction| intend(transaction, key, &Operation::Removal))?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_REMOVAL_INTENDED")?;
    let Err(error) = finish_removal(records, key) else {
        return Ok(());
    };
    if layout::pdf_path(records.root(), key).try_exists()? {
        records.transact(|transaction| settle(transaction, key.as_str()))?;
    }
    Err(error)
}

fn finish_removal(records: &Database, key: &Key) -> AppResult<()> {
    let directory = layout::document_dir(records.root(), key);
    if directory.try_exists()? {
        trash_all(vec![directory])?;
    }
    synced(records.root())?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_REMOVAL_TRASHED")?;
    records.write(|transaction| {
        record_removed(transaction, key.as_str())?;
        settle(transaction, key.as_str())
    })
}

pub fn replace(
    records: &Database,
    _held: &Publishing<'_>,
    key: &Key,
    output: TempPath,
    expected_sha256: &str,
    replacement: &Replacement,
) -> AppResult<()> {
    let operation = Operation::Replacement(replacement.clone());
    records.transact(|transaction| intend(transaction, key, &operation))?;
    let exchanged = tokio::task::block_in_place(|| {
        exchange(records.root(), key, output, expected_sha256, replacement)
    });
    match (exchanged, settle_replacement(records, key, replacement)) {
        (Ok(()), finished) => finished,
        (Err(error), Ok(())) => Err(AppError::store_failed(error)),
        (Err(error), Err(cleanup)) => Err(AppError::store_failed(format!(
            "{error}; the replacement is not yet reverted: {cleanup}"
        ))),
    }
}

fn exchange(
    root: &Path,
    key: &Key,
    output: TempPath,
    expected_sha256: &str,
    replacement: &Replacement,
) -> io::Result<()> {
    let document = layout::document_dir(root, key);
    let staging = root.join(&replacement.directory);
    fs::create_dir(&staging)?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_PROMOTION_CREATED")?;
    output
        .persist(staging.join(format!("{key}.pdf")))
        .map_err(|failed| failed.error)?;
    synced(&staging)?;
    synced(root)?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_PROMOTION_PENDING")?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_PROMOTION_BEFORE")?;
    if sha256(&fs::read(layout::pdf_path(root, key))?) != expected_sha256 {
        return Err(io::Error::other(
            "the original PDF changed during arXiv discovery",
        ));
    }
    if let Some(linked) = &replacement.linked {
        let linked_key = Key::parse(&linked.key).expect("a linked item has a valid key");
        if sha256(&fs::read(layout::pdf_path(root, &linked_key))?) != linked.sha256 {
            return Err(io::Error::other(
                "the linked arXiv PDF changed during replacement",
            ));
        }
        let linked_document = layout::document_dir(root, &linked_key);
        for name in user_files(&linked_document, &linked_key)? {
            if document.join(name).try_exists()? {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "the linked arXiv item has an attachment with the same name as the original item",
                ));
            }
        }
        moved(&linked_document, &root.join(&linked.directory))?;
    }
    exchanged(&staging, &document)?;
    synced(root)?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_PROMOTION_AFTER")?;
    Ok(())
}

fn moved(from: &Path, to: &Path) -> io::Result<()> {
    Ok(renameat2(
        AT_FDCWD,
        from,
        AT_FDCWD,
        to,
        RenameFlags::RENAME_NOREPLACE,
    )?)
}

fn exchanged(one: &Path, other: &Path) -> io::Result<()> {
    Ok(renameat2(
        AT_FDCWD,
        one,
        AT_FDCWD,
        other,
        RenameFlags::RENAME_EXCHANGE,
    )?)
}

fn user_files(directory: &Path, key: &Key) -> io::Result<Vec<std::ffi::OsString>> {
    let own = [
        format!("{key}.pdf"),
        format!("{key}.md"),
        format!("{key}{}", crate::config::EXTRACTION_SUFFIX),
        crate::config::ENRICHMENT_FAILURE.to_string(),
    ];
    let mut names = Vec::new();
    for entry in fs::read_dir(directory)? {
        let name = entry?.file_name();
        if !own.iter().any(|own| name == own.as_str()) {
            names.push(name);
        }
    }
    Ok(names)
}

fn transfer_user_files(from: &Path, from_key: &Key, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for name in user_files(from, from_key)? {
        moved(&from.join(&name), &to.join(&name))?;
    }
    synced(from)?;
    synced(to)
}

fn digest(file: &Path) -> io::Result<Option<String>> {
    match fs::read(file) {
        Ok(bytes) => Ok(Some(sha256(&bytes))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn is_exchanged(root: &Path, key: &Key, replacement: &Replacement) -> io::Result<bool> {
    let staged = root.join(&replacement.directory).join(format!("{key}.pdf"));
    Ok(match digest(&staged)? {
        Some(staged) => staged != replacement.sha256,
        None => {
            digest(&layout::pdf_path(root, key))?.as_deref() == Some(replacement.sha256.as_str())
        }
    })
}

fn settle_replacement(records: &Database, key: &Key, replacement: &Replacement) -> AppResult<()> {
    if !is_exchanged(records.root(), key, replacement)? {
        return abandon_replacement(records, key, replacement);
    }
    if let Err(error) = commit_replacement(records, key, replacement) {
        exchanged(
            &records.root().join(&replacement.directory),
            &layout::document_dir(records.root(), key),
        )?;
        abandon_replacement(records, key, replacement)?;
        return Err(error);
    }
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_PROMOTION_RECORDED")?;
    clear_replaced(records, key, replacement);
    Ok(())
}

fn clear_replaced(records: &Database, key: &Key, replacement: &Replacement) {
    if let Err(error) = trash_replaced(records, key, replacement) {
        eprintln!(
            "pdf-bucket: {key} has its preferred source; the replaced files stay in {} until the next change: {error}",
            replacement.directory
        );
    }
}

fn commit_replacement(records: &Database, key: &Key, replacement: &Replacement) -> AppResult<()> {
    records.write(|transaction| {
        let entry = Entry {
            signature: replacement.signature.clone(),
            read: FileRead::Read(replacement.record.clone()),
        };
        catalog::record(transaction, key, &entry)?;
        if let Some(linked) = &replacement.linked {
            if stored_filing(transaction, &linked.key)?
                .is_some_and(|filing| has_own_filing(&filing))
            {
                return Err(AppError::store_failed(
                    "the retired linked item has filing that requires reconciliation",
                ));
            }
            remove_item(transaction, &linked.key)?;
            add_removed(transaction, &linked.key)?;
        }
        committed(transaction, key)
    })
}

fn abandon_replacement(records: &Database, key: &Key, replacement: &Replacement) -> AppResult<()> {
    let root = records.root();
    if let Some(linked) = &replacement.linked {
        let hidden = root.join(&linked.directory);
        if hidden.try_exists()? {
            moved(&hidden, &root.join(&linked.key))?;
        }
    }
    let staging = root.join(&replacement.directory);
    if staging.try_exists()? {
        trash_all(vec![staging])?;
    }
    synced(root)?;
    records.transact(|transaction| settle(transaction, key.as_str()))
}

fn trash_replaced(records: &Database, key: &Key, replacement: &Replacement) -> AppResult<()> {
    let root = records.root();
    let document = layout::document_dir(root, key);
    let mut replaced = Vec::new();
    let staging = root.join(&replacement.directory);
    if staging.try_exists()? {
        transfer_user_files(&staging, key, &document)?;
        replaced.push(staging);
    }
    if let Some(linked) = &replacement.linked {
        let hidden = root.join(&linked.directory);
        let linked_key = Key::parse(&linked.key).expect("a linked item has a valid key");
        if hidden.try_exists()? {
            transfer_user_files(&hidden, &linked_key, &document)?;
            replaced.push(hidden);
        }
    }
    trash_all(replaced)?;
    synced(root)?;
    records.transact(|transaction| settle(transaction, key.as_str()))
}

pub fn extract(
    records: &Database,
    _held: &Publishing<'_>,
    key: &Key,
    staging: TempDir,
    markdown: &Path,
    artifacts: &Path,
) -> AppResult<()> {
    let staging = staging.keep();
    let directory = staging
        .file_name()
        .expect("a staging directory has a name")
        .to_string_lossy()
        .into_owned();
    let extraction = Extraction {
        backup: Path::new(&directory).join(PREVIOUS),
        directory,
    };
    let operation = Operation::Extraction(extraction.clone());
    if let Err(error) = records.transact(|transaction| intend(transaction, key, &operation)) {
        discard(&staging)?;
        return Err(error);
    }
    let installed =
        tokio::task::block_in_place(|| install(records.root(), key, &staging, markdown, artifacts))
            .map_err(AppError::store_failed)
            .and_then(|()| records.write(|transaction| committed(transaction, key)));
    if let Err(error) = installed {
        return Err(match revert_extraction(records, key, &extraction) {
            Ok(()) => error,
            Err(cleanup) => AppError::store_failed(format!(
                "{error}; the previous extraction is not yet restored: {cleanup}"
            )),
        });
    }
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_EXTRACTION_RECORDED")?;
    clear_displaced(records, key, &extraction);
    Ok(())
}

fn install(
    root: &Path,
    key: &Key,
    staging: &Path,
    markdown: &Path,
    artifacts: &Path,
) -> io::Result<()> {
    let live_markdown = layout::markdown_path(root, key);
    let live_artifacts = layout::extraction_dir(root, key);
    let partial = staging.join("partial");
    fs::create_dir(&partial)?;
    for (name, live) in [("markdown", &live_markdown), ("artifacts", &live_artifacts)] {
        if live.try_exists()? {
            let copy = Command::new("cp")
                .args(["--archive", "--link", "--"])
                .arg(live)
                .arg(partial.join(name))
                .output()?;
            if !copy.status.success() {
                return Err(io::Error::other(
                    String::from_utf8_lossy(&copy.stderr).into_owned(),
                ));
            }
        } else {
            File::create(partial.join(format!("no-{name}")))?;
        }
    }
    synced(&partial)?;
    fs::rename(&partial, staging.join(PREVIOUS))?;
    let displaced = staging.join(DISPLACED);
    fs::create_dir(&displaced)?;
    synced(staging)?;
    synced(root)?;
    displace(artifacts, &live_artifacts, &displaced)?;
    #[cfg(feature = "arxiv-fixtures")]
    gate("PDF_BUCKET_TEST_EXTRACTION_PUBLISH")?;
    if markdown.try_exists()? {
        displace(markdown, &live_markdown, &displaced)?;
    } else if live_markdown.try_exists()? {
        fs::rename(&live_markdown, displaced.join(format!("{key}.md")))?;
    }
    synced(&layout::document_dir(root, key))
}

fn displace(new: &Path, live: &Path, displaced: &Path) -> io::Result<()> {
    match live.symlink_metadata() {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return fs::rename(new, live),
        Err(error) => return Err(error),
    }
    exchanged(new, live)?;
    fs::rename(
        new,
        displaced.join(live.file_name().expect("a store path has a file name")),
    )
}

fn restore(root: &Path, key: &Key, backup: &Path) -> io::Result<()> {
    if !backup.try_exists()? {
        return Ok(());
    }
    for (name, live) in [
        ("artifacts", layout::extraction_dir(root, key)),
        ("markdown", layout::markdown_path(root, key)),
    ] {
        let previous = backup.join(name);
        let absent = backup.join(format!("no-{name}")).try_exists()?;
        if !absent && !previous.try_exists()? {
            continue;
        }
        match fs::rename(&live, backup.join(format!("discard-{name}"))) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        if !absent {
            fs::rename(previous, live)?;
        }
    }
    synced(&layout::document_dir(root, key))
}

pub fn discard(directory: &Path) -> io::Result<()> {
    let output = directory.join(EXTRACTION_OUTPUT);
    if output.try_exists()? {
        fs::set_permissions(&output, fs::Permissions::from_mode(0o700))?;
    }
    match fs::remove_dir_all(directory) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

fn revert_extraction(records: &Database, key: &Key, extraction: &Extraction) -> AppResult<()> {
    let root = records.root();
    restore(root, key, &root.join(&extraction.backup))?;
    end_extraction(records, key, extraction)
}

fn clear_displaced(records: &Database, key: &Key, extraction: &Extraction) {
    if let Err(error) = trash_displaced(records.root(), extraction)
        .and_then(|()| end_extraction(records, key, extraction))
    {
        eprintln!(
            "pdf-bucket: {key} has its new extraction; the replaced files stay in {} until the next change: {error}",
            extraction.directory
        );
    }
}

fn trash_displaced(root: &Path, extraction: &Extraction) -> AppResult<()> {
    let displaced = root.join(&extraction.directory).join(DISPLACED);
    if !displaced.try_exists()? {
        return Ok(());
    }
    let replaced = fs::read_dir(displaced)?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<io::Result<Vec<_>>>()?;
    trash_all(replaced)
}

fn end_extraction(records: &Database, key: &Key, extraction: &Extraction) -> AppResult<()> {
    discard(&records.root().join(&extraction.directory))?;
    synced(records.root())?;
    records.transact(|transaction| settle(transaction, key.as_str()))
}

pub fn recover(records: &Database, _held: &Publishing<'_>) -> AppResult<()> {
    let (pending, removed) = records.read(|connection| {
        let pending = connection
            .prepare("SELECT item, state = 'committed', operation FROM publications")?
            .query_map([], |row| {
                Ok(Pending {
                    item: row.get(0)?,
                    committed: row.get(1)?,
                    operation: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok((pending, crate::organization::removed_keys(connection)?))
    })?;
    for unfinished in pending {
        let key = Key::parse(&unfinished.item).ok_or_else(|| {
            AppError::internal(format!(
                "an unfinished operation names {:?}, which is no store key",
                unfinished.item
            ))
        })?;
        match column::<Operation>(&unfinished.operation)? {
            Operation::Removal if layout::pdf_path(records.root(), &key).try_exists()? => {
                records.transact(|transaction| settle(transaction, key.as_str()))?;
            }
            Operation::Removal => finish_removal(records, &key)?,
            Operation::Replacement(replacement) if unfinished.committed => {
                clear_replaced(records, &key, &replacement);
            }
            Operation::Replacement(replacement) => {
                settle_replacement(records, &key, &replacement)?;
            }
            Operation::Extraction(extraction) if unfinished.committed => {
                clear_displaced(records, &key, &extraction);
            }
            Operation::Extraction(extraction) => revert_extraction(records, &key, &extraction)?,
        }
    }
    let mut captured = Vec::new();
    for key in removed.iter().filter_map(|key| Key::parse(key)) {
        if layout::pdf_path(records.root(), &key).try_exists()? {
            captured.push(key);
        }
    }
    if captured.is_empty() {
        return Ok(());
    }
    records.transact(|transaction| {
        for key in &captured {
            crate::organization::withdraw_removed(transaction, key.as_str())?;
        }
        Ok(())
    })
}
