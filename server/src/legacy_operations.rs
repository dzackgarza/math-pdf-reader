use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use rusqlite::Transaction;
use tokio::runtime::Handle;

use crate::catalog::{self, Entry, FileRead, Signature};
use crate::contract::{Organization, PdfRecord, SourceLineage, Timestamp};
use crate::error::AppResult;
use crate::index::read_records;
use crate::layout::{self, Key};
use crate::organization::has_own_filing;
use crate::publication::{
    committed, intend, transaction_token, Extraction, Linked, Operation, Replacement,
};
use crate::python::Python;
use crate::sources::sha256;

const REPLACEMENT: &str = ".replacement-";
const LINKED: &str = ".linked-retired-";
const PROMOTION: &str = ".promotion-";
const EXTRACTION: &str = ".extraction-rollback";

pub struct Archived {
    pub name: String,
    pub sha256: String,
}

struct Unclassified {
    name: String,
    reason: Refusal,
}

struct Missing {
    promoted_at: Timestamp,
    entry: Entry,
}

#[derive(Default)]
pub struct Operations {
    replacements: BTreeMap<Key, Replacement>,
    extraction: Option<(Key, bool)>,
    missing: BTreeMap<Key, Missing>,
    unclassified: Vec<Unclassified>,
    pub archived: Vec<Archived>,
}

struct Stored {
    record: Box<PdfRecord>,
    signature: Signature,
    sha256: String,
}

#[derive(Debug, thiserror::Error)]
enum Refusal {
    #[error("{name}: {reason}")]
    Unreadable { name: String, reason: String },
    #[error("{0}: no record")]
    NoRecord(String),
    #[error("{0} has no stored PDF")]
    NoStoredPdf(Key),
    #[error("it does not hold the PDF of the paper that its name gives")]
    ForeignPdf,
    #[error("{0} has another unfinished replacement")]
    SecondReplacement(Key),
    #[error("it does not match the current paper")]
    CurrentPaperDiffers,
    #[error("it does not hold one linked arXiv PDF that names its original item")]
    NoSingleLinkedPdf,
    #[error("{0} is stored again")]
    StoredAgain(Key),
    #[error("{0} has filing that requires reconciliation")]
    OwnFiling(Key),
    #[error("it does not match the original paper")]
    OriginalPaperDiffers,
    #[error("it contains unexpected files")]
    UnexpectedFiles,
    #[error("inconsistent promotion lineage")]
    InconsistentLineage,
    #[error("it names no paper: {0}")]
    NamesNoPaper(io::Error),
    #[error("it names {0:?}, which is no store key")]
    NoStoreKey(String),
    #[error("{0} has no directory")]
    NoDirectory(Key),
    #[error("{0} has an unfinished replacement")]
    UnfinishedReplacement(Key),
}

type Classified<T> = Result<T, Refusal>;

struct Directories<'a> {
    root: &'a Path,
    python: &'a Python,
}

impl Directories<'_> {
    fn stored(&self, path: PathBuf) -> AppResult<Classified<Stored>> {
        let name = path
            .file_name()
            .expect("a stored PDF has a file name")
            .to_string_lossy()
            .into_owned();
        let signature = Signature::of(&fs::metadata(&path)?);
        let sha256 = sha256(&fs::read(&path)?);
        let read = Handle::current()
            .block_on(read_records(self.python, &[path]))?
            .pop();
        Ok(match read {
            Some(FileRead::Read(record)) => Ok(Stored {
                record,
                signature,
                sha256,
            }),
            Some(FileRead::Unreadable(reason)) => Err(Refusal::Unreadable { name, reason }),
            None => Err(Refusal::NoRecord(name)),
        })
    }

    fn current(&self, key: &Key) -> AppResult<Classified<Stored>> {
        let path = layout::pdf_path(self.root, key);
        if !path.try_exists()? {
            return Ok(Err(Refusal::NoStoredPdf(key.clone())));
        }
        self.stored(path)
    }
}

fn named_keys(directory: &Path) -> AppResult<Vec<Key>> {
    let mut keys = Vec::new();
    for entry in fs::read_dir(directory)? {
        let name = entry?.file_name();
        if let Some(key) = name
            .to_str()
            .and_then(|name| name.strip_suffix(".pdf"))
            .and_then(Key::parse)
        {
            keys.push(key);
        }
    }
    Ok(keys)
}

fn own_lineage<'a>(record: &'a PdfRecord, key: &Key) -> Option<&'a SourceLineage> {
    record.source_lineage.as_ref().filter(|lineage| {
        lineage.preferred_key.as_str() == key.as_str()
            && lineage.original_key.as_str() == key.as_str()
    })
}

fn is_empty(directory: &Path) -> AppResult<bool> {
    Ok(fs::read_dir(directory)?.next().is_none())
}

fn as_replacement(directory: String, stored: Stored, linked: Option<Linked>) -> Replacement {
    Replacement {
        directory,
        sha256: stored.sha256,
        signature: stored.signature,
        record: stored.record,
        linked,
    }
}

impl Operations {
    pub fn read(
        root: &Path,
        python: &Python,
        filing: &Organization,
        removed: &BTreeSet<String>,
    ) -> AppResult<Self> {
        let directories = Directories { root, python };
        let mut names = Vec::new();
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        names.sort();
        let mut operations = Self::default();
        for name in names.iter().filter(|name| name.starts_with(REPLACEMENT)) {
            let classified = operations.replacement(&directories, name)?;
            operations.note(name, classified);
        }
        for name in names.iter().filter(|name| name.starts_with(LINKED)) {
            let classified = operations.linked(&directories, name, filing)?;
            operations.note(name, classified);
        }
        for name in names.iter().filter(|name| name.starts_with(PROMOTION)) {
            let classified = operations.promotion(&directories, name, removed)?;
            operations.note(name, classified);
        }
        if names.iter().any(|name| name == EXTRACTION) {
            let classified = operations.extraction(root)?;
            operations.note(EXTRACTION, classified);
        }
        Ok(operations)
    }

    fn note(&mut self, name: &str, classified: Classified<()>) {
        if let Err(reason) = classified {
            self.unclassified.push(Unclassified {
                name: name.to_string(),
                reason,
            });
        }
    }

    fn archive(&mut self, name: &str, bytes: &[u8]) {
        self.archived.push(Archived {
            name: name.to_string(),
            sha256: sha256(bytes),
        });
    }

    fn replacement(
        &mut self,
        directories: &Directories<'_>,
        name: &str,
    ) -> AppResult<Classified<()>> {
        let directory = directories.root.join(name);
        if is_empty(&directory)? {
            self.archive(name, &[]);
            return Ok(Ok(()));
        }
        let keys: Vec<Key> = named_keys(&directory)?
            .into_iter()
            .filter(|key| {
                name.strip_prefix(REPLACEMENT)
                    .and_then(|rest| rest.strip_prefix(&transaction_token(key.as_str())))
                    .is_some_and(|rest| rest.starts_with('-'))
            })
            .collect();
        let [key] = keys.as_slice() else {
            return Ok(Err(Refusal::ForeignPdf));
        };
        if self.replacements.contains_key(key) {
            return Ok(Err(Refusal::SecondReplacement(key.clone())));
        }
        let hidden = match directories.stored(directory.join(format!("{key}.pdf")))? {
            Ok(hidden) => hidden,
            Err(reason) => return Ok(Err(reason)),
        };
        let current = match directories.current(key)? {
            Ok(current) => current,
            Err(reason) => return Ok(Err(reason)),
        };
        let replaces = |new: &Stored, old: &Stored| {
            own_lineage(&new.record, key)
                .is_some_and(|lineage| lineage.original_provenance == old.record.provenance)
        };
        let new = if replaces(&hidden, &current) {
            hidden
        } else if replaces(&current, &hidden) {
            current
        } else {
            return Ok(Err(Refusal::CurrentPaperDiffers));
        };
        self.replacements
            .insert(key.clone(), as_replacement(name.to_string(), new, None));
        Ok(Ok(()))
    }

    fn linked(
        &mut self,
        directories: &Directories<'_>,
        name: &str,
        filing: &Organization,
    ) -> AppResult<Classified<()>> {
        let directory = directories.root.join(name);
        let mut retired = Vec::new();
        for preferred in named_keys(&directory)? {
            let Ok(hidden) = directories.stored(directory.join(format!("{preferred}.pdf")))? else {
                continue;
            };
            let Some(lineage) = hidden.record.source_lineage.clone() else {
                continue;
            };
            let original = Key::parse(lineage.original_key.as_str());
            if lineage.preferred_key.as_str() != preferred.as_str() {
                continue;
            }
            if let Some(original) = original.filter(|original| *original != preferred) {
                retired.push((preferred, original, lineage, hidden));
            }
        }
        if retired.len() != 1 {
            return Ok(Err(Refusal::NoSingleLinkedPdf));
        }
        let (preferred, original, lineage, hidden) = retired.remove(0);
        let current = match directories.current(&original)? {
            Ok(current) => current,
            Err(reason) => return Ok(Err(reason)),
        };
        let linked = Linked {
            key: preferred.to_string(),
            directory: name.to_string(),
            sha256: hidden.sha256.clone(),
        };
        let new =
            if current.record.provenance == lineage.original_provenance {
                if layout::document_dir(directories.root, &preferred).try_exists()? {
                    return Ok(Err(Refusal::StoredAgain(preferred)));
                }
                hidden
            } else if own_lineage(&current.record, &original).is_some_and(|promoted| {
                promoted.original_provenance == lineage.original_provenance
                    && promoted.discovered_source_url == lineage.discovered_source_url
            }) {
                if filing.items.iter().any(|(key, filing)| {
                    key.as_str() == preferred.as_str() && has_own_filing(filing)
                }) {
                    return Ok(Err(Refusal::OwnFiling(preferred)));
                }
                current
            } else {
                return Ok(Err(Refusal::OriginalPaperDiffers));
            };
        match self.replacements.get_mut(&original) {
            Some(replacement) if replacement.linked.is_some() => {
                Ok(Err(Refusal::SecondReplacement(original)))
            }
            Some(replacement) => {
                replacement.linked = Some(linked);
                Ok(Ok(()))
            }
            None => {
                let staging = crate::publication::replacement_directory(&original);
                self.replacements
                    .insert(original, as_replacement(staging, new, Some(linked)));
                Ok(Ok(()))
            }
        }
    }

    fn promotion(
        &mut self,
        directories: &Directories<'_>,
        name: &str,
        removed: &BTreeSet<String>,
    ) -> AppResult<Classified<()>> {
        let directory = directories.root.join(name);
        if is_empty(&directory)? {
            self.archive(name, &[]);
            return Ok(Ok(()));
        }
        let source = directory.join("source.pdf");
        let pending = directory.join("pending.pdf");
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            if !entry.file_type()?.is_file() || (entry.path() != source && entry.path() != pending)
            {
                return Ok(Err(Refusal::UnexpectedFiles));
            }
        }
        let is_pending = pending.try_exists()?;
        let file = if is_pending { pending } else { source };
        let bytes = fs::read(&file)?;
        let promoted = match directories.stored(file)? {
            Ok(promoted) => promoted,
            Err(reason) => return Ok(Err(reason)),
        };
        let Some((key, lineage)) = promoted.record.source_lineage.as_ref().and_then(|lineage| {
            let key = Key::parse(lineage.preferred_key.as_str())?;
            let named = name
                .strip_prefix(PROMOTION)?
                .strip_prefix(&transaction_token(key.as_str()))?
                .starts_with('-');
            (named && lineage.discovered_source_url == promoted.record.provenance.pdf_url)
                .then(|| (key, lineage.clone()))
        }) else {
            return Ok(Err(Refusal::InconsistentLineage));
        };
        let stored = layout::pdf_path(directories.root, &key).try_exists()?;
        if !stored
            && !removed.contains(key.as_str())
            && (!is_pending || self.replaced_original(directories, &key, &lineage)?)
            && self
                .missing
                .get(&key)
                .is_none_or(|known| known.promoted_at.instant() < lineage.promoted_at.instant())
        {
            self.missing.insert(
                key,
                Missing {
                    promoted_at: lineage.promoted_at,
                    entry: Entry {
                        signature: promoted.signature,
                        read: FileRead::Read(promoted.record),
                    },
                },
            );
        }
        self.archive(name, &bytes);
        Ok(Ok(()))
    }

    fn replaced_original(
        &self,
        directories: &Directories<'_>,
        key: &Key,
        lineage: &SourceLineage,
    ) -> AppResult<bool> {
        let prefix = format!("{REPLACEMENT}{}-", transaction_token(key.as_str()));
        for name in self
            .unclassified
            .iter()
            .map(|directory| &directory.name)
            .filter(|name| name.starts_with(&prefix))
        {
            let original = directories.root.join(name).join(format!("{key}.pdf"));
            if original.try_exists()?
                && directories
                    .stored(original)?
                    .is_ok_and(|stored| stored.record.provenance == lineage.original_provenance)
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn extraction(&mut self, root: &Path) -> AppResult<Classified<()>> {
        let directory = root.join(EXTRACTION);
        let restored = directory.join("restored");
        let is_restored = restored.try_exists()?;
        let file = if is_restored {
            restored
        } else {
            directory.join("key")
        };
        let named = match fs::read_to_string(file) {
            Ok(named) => named,
            Err(error) => return Ok(Err(Refusal::NamesNoPaper(error))),
        };
        let Some(key) = Key::parse(&named) else {
            return Ok(Err(Refusal::NoStoreKey(named)));
        };
        if !layout::document_dir(root, &key).try_exists()? {
            return Ok(Err(Refusal::NoDirectory(key)));
        }
        if self.replacements.contains_key(&key) {
            return Ok(Err(Refusal::UnfinishedReplacement(key)));
        }
        self.extraction = Some((key, is_restored));
        Ok(Ok(()))
    }

    pub fn import(self, transaction: &Transaction<'_>) -> AppResult<()> {
        for (key, replacement) in self.replacements {
            intend(transaction, &key, &Operation::Replacement(replacement))?;
        }
        if let Some((key, is_restored)) = self.extraction {
            let operation = Operation::Extraction(Extraction {
                directory: EXTRACTION.to_string(),
                backup: PathBuf::from(EXTRACTION),
            });
            intend(transaction, &key, &operation)?;
            if is_restored {
                committed(transaction, &key)?;
            }
        }
        for (key, missing) in self.missing {
            catalog::record(transaction, &key, &missing.entry)?;
        }
        for directory in self.unclassified {
            transaction.execute(
                "INSERT INTO unclassified_directories (name, reason) VALUES (?1, ?2)",
                [directory.name, directory.reason.to_string()],
            )?;
        }
        Ok(())
    }
}
