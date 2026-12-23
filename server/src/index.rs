use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::Deserialize;
use walkdir::WalkDir;

use crate::catalog::{self, Entry, FileRead, Signature};
use crate::config::EXTRACTION_METADATA;
use crate::contract::{
    Extraction, ExtractionExtractedFilesItem, ExtractionExtractedMarkdown,
    ExtractionExtractedSourceKind, ExtractionUnlabelledFilesItem, ExtractionUnlabelledMarkdown,
    NonEmpty, PdfRecord, ReadOutcomeList, ReadOutcomeListItem, SourceLineage, StoredItem,
    StoredItemTitle,
};
use crate::error::{AppError, AppResult};
use crate::layout::{self, Key};
use crate::store::Store;

#[derive(Clone, Debug)]
pub struct IndexedItem {
    pub stored: StoredItem,
    pub source_lineage: Option<SourceLineage>,
    pub path: PathBuf,
    pub size_bytes: u64,
    pub pages: u64,
    pub extraction: Extraction,
}

#[derive(Clone, Debug)]
pub struct UnreadableFile {
    pub file: String,
    pub message: String,
}

impl UnreadableFile {
    pub fn key(&self) -> String {
        Path::new(&self.file)
            .parent()
            .expect("a stored PDF lies in the directory of its key")
            .to_string_lossy()
            .into_owned()
    }
}

pub struct Library {
    pub items: Vec<IndexedItem>,
    pub missing: Vec<IndexedItem>,
    pub unreadable: Vec<UnreadableFile>,
}

impl Library {
    pub(crate) fn keys(&self) -> BTreeSet<String> {
        self.items
            .iter()
            .chain(&self.missing)
            .map(|item| item.stored.key.to_string())
            .chain(self.unreadable.iter().map(UnreadableFile::key))
            .collect()
    }
}

pub(crate) struct MissingPromotions {
    pub items: Vec<IndexedItem>,
    pub unreadable: Vec<UnreadableFile>,
}

pub(crate) enum Indexed {
    Item(Box<IndexedItem>),
    Unreadable(UnreadableFile),
}

fn nonempty(text: String) -> NonEmpty {
    text.try_into().expect("a file name is never empty")
}

fn artifact(path: &Path, name: String) -> AppResult<(String, String, i64)> {
    let size = std::fs::metadata(path)?.len();
    let size = i64::try_from(size).map_err(AppError::internal)?;
    Ok((name, path.to_string_lossy().into_owned(), size))
}

#[derive(Deserialize)]
struct ExtractionMetadata {
    #[serde(rename = "sourceKind")]
    source_kind: ExtractionExtractedSourceKind,
    authoritative: bool,
}

fn extraction_for(root: &Path, key: &Key) -> AppResult<Extraction> {
    let markdown = layout::markdown_path(root, key);
    let directory = layout::extraction_dir(root, key);
    if !markdown.is_file() && !directory.join("source.eprint").is_file() {
        return Ok(Extraction::None);
    }
    let mut files = Vec::new();
    if directory.is_dir() {
        for entry in WalkDir::new(&directory).sort_by_file_name() {
            let entry = entry.map_err(AppError::internal)?;
            if entry.file_type().is_file()
                && entry.file_name().to_string_lossy() != EXTRACTION_METADATA
            {
                let relative = entry
                    .path()
                    .strip_prefix(&directory)
                    .expect("walkdir yields paths under its root")
                    .to_string_lossy()
                    .into_owned();
                files.push(artifact(entry.path(), relative)?);
            }
        }
    }
    files.sort_by(|a, b| a.1.cmp(&b.1));
    let name = format!("{key}.md");
    let markdown = markdown
        .is_file()
        .then(|| artifact(&markdown, name))
        .transpose()?;
    let label = match std::fs::read(directory.join(EXTRACTION_METADATA)) {
        Ok(bytes) => serde_json::from_slice::<ExtractionMetadata>(&bytes)
            .map_err(|error| format!("{EXTRACTION_METADATA} is invalid: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(format!("{EXTRACTION_METADATA} is missing"))
        }
        Err(error) => Err(format!("{EXTRACTION_METADATA} is unreadable: {error}")),
    };
    Ok(match label {
        Ok(metadata) => Extraction::Extracted {
            source_kind: metadata.source_kind,
            authoritative: metadata.authoritative,
            markdown: markdown.map(|(name, path, size_bytes)| ExtractionExtractedMarkdown {
                name: nonempty(name),
                path: nonempty(path),
                size_bytes,
            }),
            files: files
                .into_iter()
                .map(|(name, path, size_bytes)| ExtractionExtractedFilesItem {
                    name: nonempty(name),
                    path: nonempty(path),
                    size_bytes,
                })
                .collect(),
        },
        Err(reason) => {
            let Some((name, path, size_bytes)) = markdown else {
                return Ok(Extraction::None);
            };
            Extraction::Unlabelled {
                reason: nonempty(reason),
                markdown: ExtractionUnlabelledMarkdown {
                    name: nonempty(name),
                    path: nonempty(path),
                    size_bytes,
                },
                files: files
                    .into_iter()
                    .map(|(name, path, size_bytes)| ExtractionUnlabelledFilesItem {
                        name: nonempty(name),
                        path: nonempty(path),
                        size_bytes,
                    })
                    .collect(),
            }
        }
    })
}

pub(crate) fn stored_item(key: &Key, record: PdfRecord) -> StoredItem {
    StoredItem {
        key: nonempty(key.to_string()),
        provenance: record.provenance,
        title: StoredItemTitle {
            text: record.title.text,
            source: record.title.source,
        },
        authors: record.authors,
        year: record.year,
        abstract_: record.abstract_,
    }
}

struct StoredFile {
    key: Key,
    path: PathBuf,
    size_bytes: u64,
    signature: Signature,
}

fn metadata(result: std::io::Result<std::fs::Metadata>) -> AppResult<Option<std::fs::Metadata>> {
    match result {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn stored_file(root: &Path, key: Key) -> AppResult<Option<StoredFile>> {
    let directory = metadata(std::fs::symlink_metadata(layout::document_dir(root, &key)))?;
    if !directory.is_some_and(|directory| directory.is_dir()) {
        return Ok(None);
    }
    let path = layout::pdf_path(root, &key);
    Ok(metadata(std::fs::metadata(&path))?
        .filter(std::fs::Metadata::is_file)
        .map(|file| StoredFile {
            key,
            path,
            size_bytes: file.len(),
            signature: Signature::of(&file),
        }))
}

fn embedded(key: &Key, read: FileRead) -> FileRead {
    match read {
        FileRead::Read(record)
            if record.source_lineage.as_ref().is_some_and(|lineage| {
                lineage.preferred_key.as_str() != key.as_str()
                    || lineage.discovered_source_url != record.provenance.pdf_url
            }) =>
        {
            FileRead::Unreadable("inconsistent embedded source lineage".to_string())
        }
        read => read,
    }
}

fn known(entry: Option<&Entry>, file: &StoredFile) -> Option<FileRead> {
    entry
        .filter(|entry| entry.signature == file.signature)
        .map(|entry| entry.read.clone())
}

fn show_promotion<'a>(
    item: &mut IndexedItem,
    lineages: impl IntoIterator<Item = &'a SourceLineage>,
) {
    let promotion = lineages
        .into_iter()
        .filter(|lineage| {
            lineage.original_key == item.stored.key
                && lineage.original_provenance == item.stored.provenance
        })
        .max_by_key(|lineage| lineage.promoted_at.instant());
    if let Some(promotion) = promotion {
        item.source_lineage = Some(promotion.clone());
    }
}

impl Store {
    pub(crate) async fn missing_promotions(
        &self,
        present: &BTreeSet<String>,
    ) -> AppResult<MissingPromotions> {
        let mut anchors = Vec::new();
        for entry in std::fs::read_dir(self.root())? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(name) = name.strip_prefix(".promotion-") else {
                continue;
            };
            let Some((encoded, transaction)) = name.split_once('-') else {
                continue;
            };
            if uuid::Uuid::parse_str(transaction).is_err() {
                continue;
            }
            let directory = entry.path();
            if !entry.file_type()?.is_dir() || directory.join("pending.pdf").try_exists()? {
                continue;
            }
            let anchor = directory.join("source.pdf");
            if !anchor.try_exists()? {
                continue;
            }
            anchors.push((encoded.to_string(), anchor));
        }
        let paths: Vec<_> = anchors.iter().map(|(_, path)| path.clone()).collect();
        let reads = if paths.is_empty() {
            Vec::new()
        } else {
            self.read_records(&paths).await?
        };
        let mut items = Vec::new();
        let mut unreadable = Vec::new();
        for ((token, path), read) in anchors.into_iter().zip(reads) {
            if let FileRead::Read(record) = &read {
                if record
                    .source_lineage
                    .as_ref()
                    .is_some_and(|lineage| present.contains(lineage.preferred_key.as_str()))
                {
                    continue;
                }
            }
            match read {
                FileRead::Read(record) => match record.source_lineage {
                    Some(ref lineage)
                        if crate::store::transaction_token(lineage.preferred_key.as_str())
                            == token
                            && Key::parse(lineage.preferred_key.as_str()).is_some()
                            && lineage.discovered_source_url == record.provenance.pdf_url =>
                    {
                        let parsed = Key::parse(lineage.preferred_key.as_str())
                            .expect("lineage keys are validated");
                        items.push(IndexedItem {
                            pages: record.pages.get(),
                            source_lineage: record.source_lineage.clone(),
                            stored: stored_item(&parsed, *record),
                            size_bytes: std::fs::metadata(&path)?.len(),
                            path,
                            extraction: extraction_for(self.root(), &parsed)?,
                        });
                    }
                    _ => unreadable.push(UnreadableFile {
                        file: path.to_string_lossy().into_owned(),
                        message: "inconsistent promotion lineage".to_string(),
                    }),
                },
                FileRead::Unreadable(message) => unreadable.push(UnreadableFile {
                    file: path.to_string_lossy().into_owned(),
                    message,
                }),
            }
        }
        Ok(MissingPromotions { items, unreadable })
    }

    pub(crate) async fn read_records(&self, paths: &[PathBuf]) -> AppResult<Vec<FileRead>> {
        let mut args = vec!["read".to_string(), "--".to_string()];
        args.extend(paths.iter().map(|path| path.to_string_lossy().into_owned()));
        let outcomes: ReadOutcomeList = self.python().json(&args).await?;
        if outcomes.0.len() != paths.len() {
            return Err(AppError::store_failed(format!(
                "pdfbucket read answered {} outcomes for {} files",
                outcomes.0.len(),
                paths.len()
            )));
        }
        Ok(outcomes
            .0
            .into_iter()
            .map(|outcome| match outcome {
                ReadOutcomeListItem::Read { record } => FileRead::Read(record),
                ReadOutcomeListItem::Unreadable { message } => {
                    FileRead::Unreadable(message.to_string())
                }
            })
            .collect())
    }

    fn catalogued(&self, file: &StoredFile) -> AppResult<Option<FileRead>> {
        let entry = self
            .records()
            .read(|connection| catalog::entry(connection, &file.key))?;
        Ok(known(entry.as_ref(), file))
    }

    async fn catalogue(&self, files: &[&StoredFile]) -> AppResult<Vec<Entry>> {
        if files.is_empty() {
            return Ok(Vec::new());
        }
        let paths: Vec<PathBuf> = files.iter().map(|file| file.path.clone()).collect();
        let entries: Vec<Entry> = files
            .iter()
            .zip(self.read_records(&paths).await?)
            .map(|(file, read)| Entry {
                signature: file.signature.clone(),
                read: embedded(&file.key, read),
            })
            .collect();
        self.records().derive(|transaction| {
            for (file, entry) in files.iter().zip(&entries) {
                catalog::record(transaction, &file.key, entry)?;
            }
            Ok(())
        })?;
        Ok(entries)
    }

    fn indexed_item(
        &self,
        key: &Key,
        record: PdfRecord,
        size_bytes: u64,
    ) -> AppResult<IndexedItem> {
        Ok(IndexedItem {
            pages: record.pages.get(),
            source_lineage: record.source_lineage.clone(),
            stored: stored_item(key, record),
            extraction: extraction_for(self.root(), key)?,
            path: layout::pdf_path(self.root(), key),
            size_bytes,
        })
    }

    fn indexed(&self, file: &StoredFile, read: FileRead) -> AppResult<Indexed> {
        Ok(match read {
            FileRead::Read(record) => Indexed::Item(Box::new(self.indexed_item(
                &file.key,
                *record,
                file.size_bytes,
            )?)),
            FileRead::Unreadable(message) => Indexed::Unreadable(UnreadableFile {
                file: format!("{0}/{0}.pdf", file.key),
                message,
            }),
        })
    }

    fn stored_files(&self, mut keys: BTreeSet<Key>) -> AppResult<(Vec<StoredFile>, Vec<Key>)> {
        for entry in std::fs::read_dir(self.root())? {
            keys.extend(Key::parse(&entry?.file_name().to_string_lossy()));
        }
        let mut files = Vec::new();
        let mut absent = Vec::new();
        for key in keys {
            match stored_file(self.root(), key.clone())? {
                Some(file) => files.push(file),
                None => absent.push(key),
            }
        }
        Ok((files, absent))
    }

    pub async fn library(&self) -> AppResult<Library> {
        let mut library = Library {
            items: Vec::new(),
            missing: Vec::new(),
            unreadable: Vec::new(),
        };
        {
            let _cataloguing = self.inner.cataloguing.lock().await;
            let mut catalogued = self.records().read(catalog::entries)?;
            let (files, absent) = self.stored_files(catalogued.keys().cloned().collect())?;
            let changed: Vec<&StoredFile> = files
                .iter()
                .filter(|file| known(catalogued.get(&file.key), file).is_none())
                .collect();
            for (file, entry) in changed.iter().zip(self.catalogue(&changed).await?) {
                catalogued.insert(file.key.clone(), entry);
            }
            let mut gone = Vec::new();
            for key in absent {
                match catalogued.remove(&key) {
                    Some(Entry {
                        signature,
                        read: FileRead::Read(record),
                    }) if record.source_lineage.is_some() => {
                        library
                            .missing
                            .push(self.indexed_item(&key, *record, signature.size())?);
                    }
                    Some(_) => gone.push(key),
                    None => {}
                }
            }
            if !gone.is_empty() {
                self.records().derive(|transaction| {
                    for key in &gone {
                        catalog::forget(transaction, key.as_str())?;
                    }
                    Ok(())
                })?;
            }
            for file in &files {
                let entry = catalogued
                    .remove(&file.key)
                    .expect("each listed file has an entry");
                match self.indexed(file, entry.read)? {
                    Indexed::Item(item) => library.items.push(*item),
                    Indexed::Unreadable(unreadable) => library.unreadable.push(unreadable),
                }
            }
        }
        let anchored = self.missing_promotions(&library.keys()).await?;
        library.unreadable.extend(anchored.unreadable);
        let mut promotions: BTreeMap<String, Vec<SourceLineage>> = BTreeMap::new();
        for lineage in library
            .items
            .iter()
            .chain(&library.missing)
            .chain(&anchored.items)
            .filter_map(|item| item.source_lineage.clone())
        {
            promotions
                .entry(lineage.original_key.to_string())
                .or_default()
                .push(lineage);
        }
        for item in &mut library.items {
            if let Some(lineages) = promotions.get(item.stored.key.as_str()) {
                show_promotion(item, lineages);
            }
        }
        Ok(library)
    }

    pub async fn rebuild_catalog(&self) -> AppResult<Library> {
        {
            let _cataloguing = self.inner.cataloguing.lock().await;
            let (files, _) = self.stored_files(BTreeSet::new())?;
            self.catalogue(&files.iter().collect::<Vec<_>>()).await?;
        }
        self.library().await
    }

    pub async fn items(&self) -> AppResult<Vec<IndexedItem>> {
        Ok(self.library().await?.items)
    }

    pub(crate) async fn lookup(&self, key: &str) -> AppResult<Option<Indexed>> {
        let Some(key) = Key::parse(key) else {
            return Ok(None);
        };
        let Some(file) = stored_file(self.root(), key)? else {
            return Ok(None);
        };
        let read = match self.catalogued(&file)? {
            Some(read) => read,
            None => {
                let _cataloguing = self.inner.cataloguing.lock().await;
                match self.catalogued(&file)? {
                    Some(read) => read,
                    None => {
                        self.catalogue(&[&file])
                            .await?
                            .pop()
                            .expect("one file gives one entry")
                            .read
                    }
                }
            }
        };
        let mut indexed = self.indexed(&file, read)?;
        if let Indexed::Item(item) = &mut indexed {
            let lineages = self
                .records()
                .read(|connection| catalog::promotions(connection, &file.key))?;
            show_promotion(item, &lineages);
        }
        Ok(Some(indexed))
    }

    pub async fn item(&self, key: &str) -> AppResult<Option<IndexedItem>> {
        Ok(match self.lookup(key).await? {
            Some(Indexed::Item(item)) => Some(*item),
            Some(Indexed::Unreadable(_)) | None => None,
        })
    }
}
