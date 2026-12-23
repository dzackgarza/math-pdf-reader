use std::collections::{BTreeMap, BTreeSet};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use walkdir::WalkDir;

use crate::config::EXTRACTION_METADATA;
use crate::contract::{
    Extraction, ExtractionExtractedFilesItem, ExtractionExtractedMarkdown,
    ExtractionExtractedSourceKind, ExtractionUnlabelledFilesItem, ExtractionUnlabelledMarkdown,
    NonEmpty, PdfRecord, ReadOutcomeList, ReadOutcomeListItem, SourceLineage, StoredItem,
    StoredItemTitle,
};
use crate::database::Publishing;
use crate::error::{AppError, AppResult};
use crate::layout::{self, pdf_key, Key};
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

pub struct Library {
    pub items: Vec<IndexedItem>,
    pub unreadable: Vec<UnreadableFile>,
}

pub(crate) struct MissingPromotions {
    pub items: Vec<IndexedItem>,
    pub unreadable: Vec<UnreadableFile>,
}

enum Indexed {
    Item(Box<IndexedItem>),
    Unreadable(UnreadableFile),
}

#[derive(Clone)]
pub(crate) enum FileRead {
    Read(Box<PdfRecord>),
    Unreadable(String),
}

#[derive(Clone, PartialEq)]
pub(crate) struct Signature {
    inode: u64,
    size: u64,
    modified_ns: i128,
}

impl Signature {
    pub(crate) fn of(metadata: &std::fs::Metadata) -> Self {
        Self {
            inode: metadata.ino(),
            size: metadata.size(),
            modified_ns: i128::from(metadata.mtime()) * 1_000_000_000
                + i128::from(metadata.mtime_nsec()),
        }
    }
}

pub(crate) struct CachedRead {
    signature: Signature,
    read: FileRead,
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
    name: String,
    key: Key,
    path: PathBuf,
    size_bytes: u64,
    signature: Signature,
}

fn stored_file(root: &Path, key: Key) -> AppResult<Option<StoredFile>> {
    let name = format!("{key}/{key}.pdf");
    let path = layout::pdf_path(root, &key);
    let metadata = match std::fs::metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !metadata.is_file() {
        return Ok(None);
    }
    Ok(Some(StoredFile {
        key,
        size_bytes: metadata.size(),
        signature: Signature::of(&metadata),
        name,
        path,
    }))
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

    async fn reads_of(&self, files: &[StoredFile], all: bool) -> AppResult<Vec<FileRead>> {
        let mut reads = self.inner.reads.lock().await;
        let changed: Vec<&StoredFile> = files
            .iter()
            .filter(|file| {
                reads
                    .get(&file.name)
                    .is_none_or(|cached| cached.signature != file.signature)
            })
            .collect();
        if !changed.is_empty() {
            let paths: Vec<PathBuf> = changed.iter().map(|file| file.path.clone()).collect();
            let fresh = self.read_records(&paths).await?;
            for (file, read) in changed.into_iter().zip(fresh) {
                reads.insert(
                    file.name.clone(),
                    CachedRead {
                        signature: file.signature.clone(),
                        read,
                    },
                );
            }
        }
        if all {
            let listed: BTreeSet<&str> = files.iter().map(|file| file.name.as_str()).collect();
            reads.retain(|name, _| listed.contains(name.as_str()));
        }
        Ok(files
            .iter()
            .map(|file| {
                reads
                    .get(&file.name)
                    .expect("every listed file was read above")
                    .read
                    .clone()
            })
            .collect())
    }

    fn indexed(&self, file: StoredFile, read: FileRead) -> AppResult<Indexed> {
        let (key, record) = match (file.key, read) {
            (key, FileRead::Read(record)) => (key, record),
            (_, FileRead::Unreadable(message)) => {
                return Ok(Indexed::Unreadable(UnreadableFile {
                    file: file.name,
                    message,
                }));
            }
        };
        let lineage = record.source_lineage.clone();
        if let Some(lineage) = &lineage {
            if lineage.preferred_key.as_str() != key.as_str()
                || lineage.discovered_source_url != record.provenance.pdf_url
            {
                return Ok(Indexed::Unreadable(UnreadableFile {
                    message: "inconsistent embedded source lineage".to_string(),
                    file: file.name,
                }));
            }
        }
        Ok(Indexed::Item(Box::new(IndexedItem {
            pages: record.pages.get(),
            stored: stored_item(&key, *record),
            source_lineage: lineage,
            extraction: extraction_for(self.root(), &key)?,
            path: file.path,
            size_bytes: file.size_bytes,
        })))
    }

    pub async fn library(&self) -> AppResult<Library> {
        let mut keys = Vec::new();
        for entry in std::fs::read_dir(self.root())? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if entry.file_type()?.is_dir() && !name.starts_with('.') {
                if let Some(key) = Key::parse(&name) {
                    keys.push(key);
                }
            }
        }
        keys.sort();
        let mut files = Vec::new();
        for key in keys {
            if let Some(file) = stored_file(self.root(), key)? {
                files.push(file);
            }
        }
        let reads = self.reads_of(&files, true).await?;
        let mut library = Library {
            items: Vec::new(),
            unreadable: Vec::new(),
        };
        for (file, read) in files.into_iter().zip(reads) {
            match self.indexed(file, read)? {
                Indexed::Item(item) => library.items.push(*item),
                Indexed::Unreadable(unreadable) => library.unreadable.push(unreadable),
            }
        }
        let present: BTreeSet<String> = library
            .items
            .iter()
            .map(|item| item.stored.key.to_string())
            .chain(library.unreadable.iter().filter_map(|file| {
                pdf_key(file.file.rsplit('/').next().unwrap_or(&file.file))
                    .map(|key| key.to_string())
            }))
            .collect();
        let missing = self.missing_promotions(&present).await?;
        library.unreadable.extend(missing.unreadable);
        let provenance: BTreeMap<_, _> = library
            .items
            .iter()
            .map(|item| (item.stored.key.as_str(), &item.stored.provenance))
            .collect();
        let mut originals: BTreeMap<String, SourceLineage> = BTreeMap::new();
        for lineage in library
            .items
            .iter()
            .chain(missing.items.iter())
            .filter_map(|item| item.source_lineage.as_ref())
        {
            if provenance.get(lineage.original_key.as_str()) != Some(&&lineage.original_provenance)
            {
                continue;
            }
            let key = lineage.original_key.to_string();
            match originals.get(&key) {
                Some(previous)
                    if previous.promoted_at.instant() >= lineage.promoted_at.instant() => {}
                _ => {
                    originals.insert(key, lineage.clone());
                }
            }
        }
        for item in &mut library.items {
            if let Some(lineage) = originals.get(item.stored.key.as_str()) {
                if lineage.original_provenance == item.stored.provenance {
                    item.source_lineage = Some(lineage.clone());
                }
            }
        }
        Ok(library)
    }

    pub async fn items(&self) -> AppResult<Vec<IndexedItem>> {
        Ok(self.library().await?.items)
    }

    pub async fn item(&self, key: &str) -> AppResult<Option<IndexedItem>> {
        if Key::parse(key).is_none() {
            return Ok(None);
        }
        Ok(self
            .library()
            .await?
            .items
            .into_iter()
            .find(|item| item.stored.key.as_str() == key))
    }
}

#[derive(Clone)]
pub struct LibraryIndex {
    store: Store,
}

impl LibraryIndex {
    pub fn new(store: Store) -> Self {
        Self { store }
    }

    pub(crate) async fn missing_promotions(
        &self,
        present: &BTreeSet<String>,
    ) -> AppResult<MissingPromotions> {
        self.store.missing_promotions(present).await
    }

    pub(crate) async fn clean_pending_promotions(&self, held: &Publishing<'_>) -> AppResult<()> {
        self.store.clean_pending_promotions(held).await
    }

    pub async fn library(&self) -> AppResult<Library> {
        self.store.library().await
    }

    pub async fn items(&self) -> AppResult<Vec<IndexedItem>> {
        self.store.items().await
    }

    pub async fn item(&self, key: &str) -> AppResult<Option<IndexedItem>> {
        self.store.item(key).await
    }
}
