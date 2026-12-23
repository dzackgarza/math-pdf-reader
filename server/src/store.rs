use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use axum::body::Bytes;
use axum::http::StatusCode;
use clearurls::UrlCleaner;
use futures::{Stream, StreamExt};
use sha2::{Digest, Sha256};
use tempfile::{NamedTempFile, TempDir, TempPath};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::{Mutex, OwnedMutexGuard};
use tokio_util::io::ReaderStream;

use crate::catalog::{self, FileRead, Signature};
use crate::config::{PAGE_OUT_OF_RANGE_EXIT, PDF_HEADER_WINDOW};
use crate::contract::{
    ApiErrorErrorKind, NonEmpty, Provenance, SourceLineage, StoredItem, Timestamp, TitleSource,
};
use crate::database::{Database, Publishing};
use crate::error::{AppError, AppResult};
use crate::index::{stored_item, unreadable, UnreadableFile};
use crate::layout::{self, candidate_keys, is_pdf, Key};
use crate::publication::{self, Linked};
use crate::python::{PdfFailure, Python};
use crate::sources::{digest, sha256};

static URL_CLEANER: LazyLock<UrlCleaner> =
    LazyLock::new(|| UrlCleaner::from_embedded_rules().expect("the embedded rules parse"));

pub struct Upload {
    pub pdf: Staged,
    pub filename: Option<String>,
    pub pdf_url: String,
    pub title_hint: String,
}

pub struct ResolvedMetadata {
    pub title: String,
    pub authors: Vec<String>,
    pub year: Option<i64>,
    pub abstract_: Option<String>,
}

pub struct Captured {
    pub item: StoredItem,
    pub stored_sha256: String,
    pub existing: bool,
}

pub enum Replacement {
    Replaced,
    Stale { stored_sha256: String },
    ProvenanceMismatch,
}

pub enum Restoration {
    Restored { stored_sha256: String },
    Present,
}

pub struct OpenedPdf {
    pub file: tokio::fs::File,
    pub sha256: String,
    pub provenance: Provenance,
}

pub(crate) struct Inner {
    records: Arc<Database>,
    pub(crate) python: Python,
    pub(crate) cataloguing: Mutex<()>,
    placing: Mutex<()>,
    keys: std::sync::Mutex<HashMap<Key, Arc<Mutex<()>>>>,
    metadata_writes: std::sync::Mutex<HashMap<Key, MetadataWrites>>,
}

struct MetadataWrites {
    stored_sha256: String,
    bases: HashSet<String>,
}

impl From<&StoredItem> for ResolvedMetadata {
    fn from(item: &StoredItem) -> Self {
        Self {
            title: item.title.text.to_string(),
            authors: item
                .authors
                .iter()
                .map(|author| author.to_string())
                .collect(),
            year: item.year,
            abstract_: item.abstract_.as_ref().map(|text| text.to_string()),
        }
    }
}

fn metadata_args(path: &Path, source: TitleSource, metadata: &ResolvedMetadata) -> Vec<String> {
    let mut args = vec!["embed-metadata".to_string()];
    args.extend(
        metadata
            .authors
            .iter()
            .map(|author| format!("--author={author}")),
    );
    if let Some(year) = metadata.year {
        args.push(format!("--year={year}"));
    }
    if let Some(abstract_) = &metadata.abstract_ {
        args.push(format!("--abstract={abstract_}"));
    }
    args.extend([
        "--".to_string(),
        path.to_string_lossy().into_owned(),
        metadata.title.clone(),
        source.to_string(),
    ]);
    args
}

#[derive(Clone)]
pub struct Store {
    pub(crate) inner: Arc<Inner>,
}

#[derive(Clone, Copy)]
enum Placement {
    New,
    Over,
}

fn temporary(directory: &Path) -> std::io::Result<NamedTempFile> {
    tempfile::Builder::new()
        .prefix(".")
        .suffix(".partial")
        .tempfile_in(directory)
}

#[cfg(feature = "arxiv-fixtures")]
pub(crate) fn test_gate(variable: &str) -> std::io::Result<()> {
    let Some(base) = std::env::var_os(variable) else {
        return Ok(());
    };
    let base = PathBuf::from(base);
    std::fs::write(base.with_extension("ready"), b"ready")?;
    let release = base.with_extension("release");
    let start = std::time::Instant::now();
    while !release.try_exists()? {
        if start.elapsed() > std::time::Duration::from_secs(30) {
            return Err(std::io::Error::other(format!("{variable} timed out")));
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    Ok(())
}

fn staged(directory: &Path, bytes: &[u8]) -> std::io::Result<TempPath> {
    let mut file = temporary(directory)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    Ok(file.into_temp_path())
}

const HEAD: usize = PDF_HEADER_WINDOW + b"%PDF-".len();

pub struct Staged {
    path: TempPath,
    pub sha256: String,
    head: Vec<u8>,
}

impl Staged {
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn is_pdf(&self) -> bool {
        is_pdf(&self.head)
    }
}

pub enum StageFailure<E> {
    Read(E),
    Write(std::io::Error),
}

pub async fn stage<E>(
    directory: &Path,
    chunks: impl Stream<Item = Result<Bytes, E>>,
) -> Result<Staged, StageFailure<E>> {
    let (file, path) = temporary(directory)
        .map_err(StageFailure::Write)?
        .into_parts();
    let mut file = tokio::fs::File::from_std(file);
    let (mut hasher, mut head) = (Sha256::new(), Vec::with_capacity(HEAD));
    let mut chunks = std::pin::pin!(chunks);
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(StageFailure::Read)?;
        hasher.update(&chunk[..]);
        let wanted = HEAD.saturating_sub(head.len()).min(chunk.len());
        head.extend_from_slice(&chunk[..wanted]);
        file.write_all(&chunk).await.map_err(StageFailure::Write)?;
    }
    file.sync_all().await.map_err(StageFailure::Write)?;
    Ok(Staged {
        path,
        sha256: hex::encode(hasher.finalize()),
        head,
    })
}

pub async fn stage_file(
    directory: &Path,
    path: &Path,
) -> Result<Staged, StageFailure<std::io::Error>> {
    let file = tokio::fs::File::open(path)
        .await
        .map_err(StageFailure::Read)?;
    stage(directory, ReaderStream::new(file)).await
}

fn commit(staged: TempPath, path: &Path, placement: Placement) -> std::io::Result<()> {
    let directory = path.parent().expect("a written file lies in a directory");
    std::fs::create_dir_all(directory)?;
    match placement {
        Placement::New => staged.persist_noclobber(path),
        Placement::Over => staged.persist(path),
    }
    .map_err(|failed| failed.error)?;
    std::fs::File::open(directory)?.sync_all()
}

pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> std::io::Result<T> + Send + 'static,
) -> AppResult<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(AppError::internal)?
        .map_err(AppError::store_failed)
}

pub(crate) fn trash_all(paths: Vec<PathBuf>) -> AppResult<()> {
    tokio::task::block_in_place(|| trash::delete_all(paths))
        .map_err(|error| AppError::store_failed(format!("cannot move to the trash: {error}")))
}

fn not_a_pdf(message: &str) -> AppError {
    AppError::api(StatusCode::BAD_REQUEST, ApiErrorErrorKind::NotAPdf, message)
}

fn provenance_args(provenance: &Provenance) -> Vec<String> {
    vec![
        "embed-provenance".to_string(),
        format!("--pdf-url={}", provenance.pdf_url),
        format!("--captured-at={}", provenance.captured_at),
        format!("--original-sha256={}", *provenance.original_sha256),
        format!("--title-hint={}", *provenance.title_hint),
    ]
}

impl Store {
    pub fn new(records: Arc<Database>, python: Python) -> Self {
        Self {
            inner: Arc::new(Inner {
                records,
                python,
                cataloguing: Mutex::new(()),
                placing: Mutex::new(()),
                keys: std::sync::Mutex::new(HashMap::new()),
                metadata_writes: std::sync::Mutex::new(HashMap::new()),
            }),
        }
    }

    pub fn root(&self) -> &Path {
        self.inner.records.root()
    }

    pub fn records(&self) -> &Database {
        &self.inner.records
    }

    pub fn python(&self) -> &Python {
        &self.inner.python
    }

    pub async fn annotations(&self, path: &Path) -> AppResult<u64> {
        let args = [
            "annotations".to_string(),
            "--".to_string(),
            path.to_string_lossy().into_owned(),
        ];
        Ok(self.python().json(&args).await?)
    }

    pub fn pdf_path(&self, key: &str) -> AppResult<Option<PathBuf>> {
        Ok(self
            .stored_key(key)?
            .map(|key| layout::pdf_path(self.root(), &key)))
    }

    fn stored_key(&self, key: &str) -> AppResult<Option<Key>> {
        let Some(key) = Key::parse(key) else {
            return Ok(None);
        };
        let path = layout::pdf_path(self.root(), &key);
        match std::fs::metadata(&path) {
            Ok(metadata) => Ok(metadata.is_file().then_some(key)),
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                Ok(None)
            }
            Err(error) => Err(AppError::store_failed(format!(
                "cannot check the stored PDF {}: stat: {error}",
                path.display()
            ))),
        }
    }

    pub fn require_all(&self, keys: &[&str]) -> AppResult<()> {
        let mut unstored: Vec<&str> = Vec::new();
        for key in keys {
            if self.stored_key(key)?.is_none() {
                unstored.push(key);
            }
        }
        if unstored.is_empty() {
            return Ok(());
        }
        Err(AppError::unknown_item(&unstored.join(", ")))
    }

    fn existing_key(&self, key: &str) -> AppResult<Key> {
        self.stored_key(key)?
            .ok_or_else(|| AppError::unknown_item(key))
    }

    async fn lock(&self, key: &Key) -> OwnedMutexGuard<()> {
        let lock = Arc::clone(
            self.inner
                .keys
                .lock()
                .expect("the key locks are never poisoned")
                .entry(key.clone())
                .or_default(),
        );
        lock.lock_owned().await
    }

    async fn embedded(
        &self,
        source: &Path,
        provenance: &Provenance,
    ) -> AppResult<(TempPath, String)> {
        let output = temporary(self.root())
            .map_err(AppError::store_failed)?
            .into_temp_path();
        let mut args = provenance_args(provenance);
        args.extend([
            "--".to_string(),
            source.to_string_lossy().into_owned(),
            output.to_string_lossy().into_owned(),
        ]);
        self.inner.python.run(&args).await?;
        let written = tokio::fs::File::open(&output)
            .await
            .map_err(AppError::store_failed)?;
        written.sync_all().await.map_err(AppError::store_failed)?;
        let stored_sha256 = digest(ReaderStream::new(written))
            .await
            .map_err(AppError::store_failed)?;
        Ok((output, stored_sha256))
    }

    async fn embed_lineage(
        &self,
        source: &Path,
        lineage: &SourceLineage,
    ) -> AppResult<(TempPath, String)> {
        let output = temporary(self.root())?.into_temp_path();
        let args = vec![
            "embed-lineage".to_string(),
            format!("--original-key={}", lineage.original_key.as_str()),
            format!(
                "--original-provenance={}",
                serde_json::to_string(&lineage.original_provenance)?
            ),
            format!("--preferred-key={}", lineage.preferred_key.as_str()),
            format!("--discovered-source-url={}", lineage.discovered_source_url),
            format!("--promoted-at={}", lineage.promoted_at),
            "--".to_string(),
            source.to_string_lossy().into_owned(),
            output.to_string_lossy().into_owned(),
        ];
        self.inner.python.run(&args).await?;
        #[cfg(feature = "arxiv-fixtures")]
        if std::env::var_os("PDF_BUCKET_TEST_LINEAGE_SYNC_FAILURE").is_some() {
            return Err(AppError::store_failed("injected lineage sync failure"));
        }
        let file = tokio::fs::File::open(&output).await?;
        file.sync_all().await?;
        let sha256 = digest(ReaderStream::new(file)).await?;
        Ok((output, sha256))
    }

    async fn holding(&self, original_sha256: &str) -> AppResult<Option<StoredItem>> {
        let holders = self
            .records()
            .read(|connection| catalog::holders(connection, original_sha256))?;
        for key in holders {
            if let Some(indexed) = self.item(&key).await? {
                if *indexed.stored.provenance.original_sha256 == original_sha256 {
                    return Ok(Some(indexed.stored));
                }
            }
        }
        Ok(self
            .items()
            .await?
            .into_iter()
            .map(|indexed| indexed.stored)
            .find(|stored| *stored.provenance.original_sha256 == original_sha256))
    }

    pub async fn already(&self, upload: &Upload) -> AppResult<Option<Captured>> {
        if !upload.pdf.is_pdf() {
            return Err(not_a_pdf(
                "the bytes carry no %PDF- header in their first 1024 bytes",
            ));
        }
        let Some(item) = self.holding(&upload.pdf.sha256).await? else {
            return Ok(None);
        };
        let stored = self
            .open(&item.key)
            .await?
            .ok_or_else(|| AppError::unknown_item(&item.key))?;
        Ok(Some(Captured {
            item,
            stored_sha256: stored.sha256,
            existing: true,
        }))
    }

    async fn require_stored(&self, key: &Key) -> AppResult<StoredItem> {
        match self.item(key.as_str()).await? {
            Some(indexed) => Ok(indexed.stored),
            None => Err(AppError::store_failed(format!(
                "{key}.pdf is not readable after it was written"
            ))),
        }
    }

    pub async fn capture(&self, upload: &Upload, held: &BTreeSet<String>) -> AppResult<Captured> {
        let (embedded, stored_sha256) = self.prepare_capture(upload).await?;
        self.place_capture(upload, held, embedded, stored_sha256)
            .await
    }

    pub async fn replace_from_arxiv(
        &self,
        held: &Publishing<'_>,
        upload: &Upload,
        metadata: &ResolvedMetadata,
        original_key: &NonEmpty,
        original_provenance: &Provenance,
        expected_sha256: &str,
        linked_preferred: Option<&str>,
    ) -> AppResult<(Captured, SourceLineage)> {
        let embedded = if linked_preferred.is_some() {
            None
        } else {
            let (captured, _) = self.prepare_capture(upload).await?;
            let bytes = self
                .inner
                .python
                .run(&metadata_args(&captured, TitleSource::Resolver, metadata))
                .await?;
            let root = self.root().to_path_buf();
            Some(blocking(move || staged(&root, &bytes)).await?)
        };
        let _placing = self.inner.placing.lock().await;
        let key = Key::parse(original_key.as_str()).expect("an indexed item has a key");
        let _key = self.lock(&key).await;
        if self
            .item(key.as_str())
            .await?
            .as_ref()
            .map(|item| &item.stored.provenance)
            != Some(original_provenance)
        {
            return Err(AppError::store_failed(
                "the original item changed during arXiv discovery",
            ));
        }
        if let Some(other) = self.holding(&upload.pdf.sha256).await? {
            if other.key != *original_key && Some(other.key.as_str()) != linked_preferred {
                return Err(AppError::api(
                    StatusCode::CONFLICT,
                    ApiErrorErrorKind::StoreFailed,
                    format!("arXiv PDF is already stored as {}", other.key.as_str()),
                ));
            }
        }
        let lineage = SourceLineage {
            original_key: original_key.clone(),
            original_provenance: original_provenance.clone(),
            preferred_key: original_key.clone(),
            discovered_source_url: upload.pdf_url.clone(),
            promoted_at: Timestamp::now(),
        };
        let source = embedded.as_deref().unwrap_or(upload.pdf.path());
        let (output, stored_sha256) = self.embed_lineage(source, &lineage).await?;
        let record = match self.read_records(&[output.to_path_buf()]).await?.pop() {
            Some(FileRead::Read(record)) if record.source_lineage.as_ref() == Some(&lineage) => {
                record
            }
            Some(FileRead::Read(_)) => {
                return Err(AppError::store_failed(
                    "the staged PDF did not retain its source lineage",
                ))
            }
            Some(FileRead::Unreadable(message)) => return Err(AppError::store_failed(message)),
            None => return Err(AppError::store_failed("the staged PDF returned no record")),
        };
        let replacement = publication::Replacement {
            directory: publication::replacement_directory(&key),
            sha256: stored_sha256.clone(),
            signature: Signature::of(&std::fs::metadata(&output)?),
            record: record.clone(),
            linked: linked_preferred.map(|preferred| Linked {
                key: preferred.to_string(),
                directory: format!(".linked-retired-{}", uuid::Uuid::new_v4()),
                sha256: upload.pdf.sha256.clone(),
            }),
        };
        publication::replace(
            self.records(),
            held,
            &key,
            output,
            expected_sha256,
            &replacement,
        )?;
        let item = stored_item(&key, *record);
        Ok((
            Captured {
                item,
                stored_sha256,
                existing: false,
            },
            lineage,
        ))
    }

    async fn prepare_capture(&self, upload: &Upload) -> AppResult<(TempPath, String)> {
        if !upload.pdf.is_pdf() {
            return Err(not_a_pdf(
                "the bytes carry no %PDF- header in their first 1024 bytes",
            ));
        }
        let original_sha256 = upload.pdf.sha256.clone();
        let pdf_url = URL_CLEANER
            .clear_single_url_str(&upload.pdf_url)
            .map_err(|error| AppError::invalid(format!("the PDF URL does not parse: {error}")))?
            .into_owned();
        let provenance = Provenance {
            pdf_url,
            captured_at: Timestamp::now(),
            original_sha256: original_sha256
                .clone()
                .try_into()
                .expect("a SHA-256 digest is 64 hex digits"),
            title_hint: upload
                .title_hint
                .clone()
                .try_into()
                .map_err(|_empty| AppError::invalid("the title hint is empty"))?,
        };
        self.embedded(upload.pdf.path(), &provenance).await
    }

    async fn place_capture(
        &self,
        upload: &Upload,
        held: &BTreeSet<String>,
        embedded: TempPath,
        stored_sha256: String,
    ) -> AppResult<Captured> {
        let original_sha256 = &upload.pdf.sha256;
        let _placing = self.inner.placing.lock().await;
        if let Some(captured) = self.already(upload).await? {
            return Ok(captured);
        }
        for key in candidate_keys(upload.filename.as_deref(), original_sha256) {
            let path = layout::pdf_path(self.root(), &key);
            if held.contains(key.as_str())
                || layout::document_dir(self.root(), &key).try_exists()?
            {
                continue;
            }
            blocking(move || commit(embedded, &path, Placement::New)).await?;
            return Ok(Captured {
                item: self.require_stored(&key).await?,
                stored_sha256,
                existing: false,
            });
        }
        Err(AppError::store_failed(format!(
            "every key {:?} gives is held by a different PDF, the filing or the index export",
            upload.filename
        )))
    }

    pub async fn open(&self, key: &str) -> AppResult<Option<OpenedPdf>> {
        let Some(key) = Key::parse(key) else {
            return Ok(None);
        };
        loop {
            let mut file = match tokio::fs::File::open(layout::pdf_path(self.root(), &key)).await {
                Ok(file) => file,
                Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(error.into()),
            };
            let signature = Signature::of(&file.metadata().await?);
            self.lookup(key.as_str()).await?;
            let (entry, catalogued) = self.records().read(|connection| {
                Ok((
                    catalog::entry(connection, &key)?,
                    catalog::edition(connection, &key, &signature)?,
                ))
            })?;
            let Some(entry) = entry.filter(|entry| entry.signature == signature) else {
                continue;
            };
            let provenance = match entry.read {
                FileRead::Read(record) => record.provenance,
                FileRead::Unreadable(message) => {
                    return Err(unreadable(&UnreadableFile::of(&key, message)))
                }
            };
            let sha256 = match catalogued {
                Some(sha256) => sha256,
                None => {
                    let mut bytes = Vec::new();
                    file.read_to_end(&mut bytes).await?;
                    file.rewind().await?;
                    let sha256 = sha256(&bytes);
                    self.records().derive(|transaction| {
                        catalog::record_edition(transaction, &key, &signature, &sha256)
                    })?;
                    sha256
                }
            };
            return Ok(Some(OpenedPdf {
                file,
                sha256,
                provenance,
            }));
        }
    }

    fn only_metadata_since(&self, key: &Key, stored_sha256: &str, base_sha256: &str) -> bool {
        self.inner
            .metadata_writes
            .lock()
            .expect("the metadata writes are never poisoned")
            .get(key)
            .is_some_and(|writes| {
                writes.stored_sha256 == stored_sha256 && writes.bases.contains(base_sha256)
            })
    }

    fn metadata_written(&self, key: &Key, base_sha256: String, stored_sha256: String) {
        let mut writes = self
            .inner
            .metadata_writes
            .lock()
            .expect("the metadata writes are never poisoned");
        let mut bases = match writes.remove(key) {
            Some(earlier) if earlier.stored_sha256 == base_sha256 => earlier.bases,
            _ => HashSet::new(),
        };
        bases.insert(base_sha256);
        writes.insert(
            key.clone(),
            MetadataWrites {
                stored_sha256,
                bases,
            },
        );
    }

    pub async fn replace(
        &self,
        key: &str,
        bytes: Vec<u8>,
        base_sha256: &str,
    ) -> AppResult<Replacement> {
        if !is_pdf(&bytes) {
            return Err(not_a_pdf("the request body is not a PDF"));
        }
        let key = self.existing_key(key)?;
        let _key = self.lock(&key).await;
        let path = layout::pdf_path(self.root(), &key);
        let stored_sha256 = sha256(&tokio::fs::read(&path).await?);
        let rebased = stored_sha256 != base_sha256;
        if rebased && !self.only_metadata_since(&key, &stored_sha256, base_sha256) {
            return Ok(Replacement::Stale { stored_sha256 });
        }
        let indexed = self
            .item(key.as_str())
            .await?
            .ok_or_else(|| AppError::unknown_item(key.as_str()))?;
        let lineage = indexed
            .source_lineage
            .filter(|lineage| lineage.preferred_key.as_str() == key.as_str());
        let stored = indexed.stored;
        let saved_sha256 = sha256(&bytes);
        let root = self.root().to_path_buf();
        let saved = blocking({
            let root = root.clone();
            move || staged(&root, &bytes)
        })
        .await?;
        let (placed, placed_sha256) = if rebased {
            let metadata = ResolvedMetadata::from(&stored);
            let args = metadata_args(&saved, stored.title.source, &metadata);
            let bytes = self.inner.python.run(&args).await?;
            let sha256 = sha256(&bytes);
            (blocking(move || staged(&root, &bytes)).await?, sha256)
        } else {
            (saved, saved_sha256.clone())
        };
        let offered = self
            .read_records(&[placed.to_path_buf()])
            .await?
            .pop()
            .expect("one path read gives one outcome");
        let offered = match offered {
            FileRead::Read(record) => record,
            FileRead::Unreadable(message) => {
                return Err(AppError::api(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    ApiErrorErrorKind::UnreadablePdf,
                    message,
                ))
            }
        };
        if serde_json::to_value(&offered.provenance)? != serde_json::to_value(&stored.provenance)?
            || offered
                .source_lineage
                .as_ref()
                .is_some_and(|offered| Some(offered) != lineage.as_ref())
        {
            return Ok(Replacement::ProvenanceMismatch);
        }
        let restored_lineage = lineage.is_some() && offered.source_lineage.is_none();
        let (placed, placed_sha256) =
            if let Some(lineage) = lineage.as_ref().filter(|_| restored_lineage) {
                self.embed_lineage(&placed, lineage).await?
            } else {
                (placed, placed_sha256)
            };
        blocking(move || commit(placed, &path, Placement::Over)).await?;
        if rebased || restored_lineage {
            self.metadata_written(&key, saved_sha256, placed_sha256);
        }
        Ok(Replacement::Replaced)
    }

    pub async fn record_metadata(
        &self,
        key: &str,
        expected_provenance: &Provenance,
        source: TitleSource,
        metadata: &ResolvedMetadata,
    ) -> AppResult<StoredItem> {
        let key = self.existing_key(key)?;
        let _key = self.lock(&key).await;
        let current = self.item(key.as_str()).await?;
        if current.as_ref().map(|item| &item.stored.provenance) != Some(expected_provenance) {
            return Err(AppError::api(
                StatusCode::CONFLICT,
                ApiErrorErrorKind::StoreFailed,
                format!(
                    "{key}.pdf was replaced while its metadata was looked up, so its title and authors stay as they are"
                ),
            ));
        }
        let path = layout::pdf_path(self.root(), &key);
        let base_sha256 = sha256(&tokio::fs::read(&path).await?);
        let bytes = self
            .inner
            .python
            .run(&metadata_args(&path, source, metadata))
            .await?;
        let stored_sha256 = sha256(&bytes);
        let root = self.root().to_path_buf();
        blocking(move || commit(staged(&root, &bytes)?, &path, Placement::Over)).await?;
        self.metadata_written(&key, base_sha256, stored_sha256);
        self.require_stored(&key).await
    }

    pub async fn restore(
        &self,
        key: &str,
        pdf: &Staged,
        provenance: &Provenance,
        lineage: Option<&SourceLineage>,
    ) -> AppResult<Restoration> {
        let parsed = Key::parse(key).ok_or_else(|| {
            AppError::store_failed(format!(
                "the index export lists {key:?}, which is no store key"
            ))
        })?;
        if pdf.sha256 != *provenance.original_sha256 {
            return Err(AppError::internal(format!(
                "{key}: the bytes hash to {}, not the recorded original {}",
                pdf.sha256, *provenance.original_sha256
            )));
        }
        let (embedded, stored_sha256) = self.embedded(pdf.path(), provenance).await?;
        let (embedded, stored_sha256) = match lineage {
            Some(lineage)
                if lineage.preferred_key.as_str() == key
                    && lineage.discovered_source_url == provenance.pdf_url =>
            {
                self.embed_lineage(&embedded, lineage).await?
            }
            Some(_) => {
                return Err(AppError::store_failed(format!(
                    "{key} has inconsistent recovery lineage"
                )))
            }
            None => (embedded, stored_sha256),
        };
        let _placing = self.inner.placing.lock().await;
        let path = layout::pdf_path(self.root(), &parsed);
        if path.exists() {
            return Ok(Restoration::Present);
        }
        blocking(move || commit(embedded, &path, Placement::New)).await?;
        Ok(Restoration::Restored { stored_sha256 })
    }

    pub async fn remove(&self, held: &Publishing<'_>, key: &str) -> AppResult<()> {
        let key = self.existing_key(key)?;
        let _key = self.lock(&key).await;
        publication::remove(self.records(), held, &key)
    }

    pub async fn place_extraction(
        &self,
        key: &str,
        expected_provenance: &Provenance,
        staging: TempDir,
        markdown: &Path,
        artifacts: &Path,
    ) -> AppResult<()> {
        let held = self.records().publishing().await?;
        let key = self.existing_key(key)?;
        let _key = self.lock(&key).await;
        let current = self.item(key.as_str()).await?;
        if current.as_ref().map(|item| &item.stored.provenance) != Some(expected_provenance) {
            publication::discard(&staging.keep())?;
            return Err(AppError::api(
                StatusCode::CONFLICT,
                ApiErrorErrorKind::StoreFailed,
                format!("{key}.pdf changed while its extraction ran"),
            ));
        }
        publication::extract(self.records(), &held, &key, staging, markdown, artifacts)?;
        let failure =
            layout::document_dir(self.root(), &key).join(crate::config::ENRICHMENT_FAILURE);
        if failure.exists() {
            trash_all(vec![failure])?;
        }
        Ok(())
    }

    pub async fn record_enrichment_failure(
        &self,
        item: &StoredItem,
        reason: &str,
    ) -> AppResult<()> {
        let key = self.existing_key(&item.key)?;
        let _guard = self.lock(&key).await;
        let current = self.item(key.as_str()).await?;
        if current.as_ref().map(|entry| &entry.stored.provenance) == Some(&item.provenance) {
            let directory = layout::document_dir(self.root(), &key);
            let failure = staged(&directory, reason.as_bytes())?;
            failure
                .persist(directory.join(crate::config::ENRICHMENT_FAILURE))
                .map_err(|error| AppError::internal(error.error))?;
        }
        Ok(())
    }

    pub async fn thumbnail(&self, key: &str, width: u32) -> AppResult<Vec<u8>> {
        let _key = self.lock(&self.existing_key(key)?).await;
        let key = self.existing_key(key)?;
        let args = [
            "thumbnail".to_string(),
            "--".to_string(),
            layout::pdf_path(self.root(), &key)
                .to_string_lossy()
                .into_owned(),
            width.to_string(),
        ];
        Ok(self.inner.python.run(&args).await?)
    }

    pub async fn text(&self, key: &str, page: Option<u32>) -> AppResult<String> {
        let _key = self.lock(&self.existing_key(key)?).await;
        let key = self.existing_key(key)?;
        let mut args = vec!["text".to_string()];
        if let Some(page) = page {
            args.extend(["--page".to_string(), page.to_string()]);
        }
        args.extend([
            "--".to_string(),
            layout::pdf_path(self.root(), &key)
                .to_string_lossy()
                .into_owned(),
        ]);
        let stdout = self.inner.python.run(&args).await.map_err(page_failure)?;
        String::from_utf8(stdout).map_err(AppError::internal)
    }
}

fn page_failure(failure: PdfFailure) -> AppError {
    match failure {
        PdfFailure::Crashed { status, stderr } if status.code() == Some(PAGE_OUT_OF_RANGE_EXIT) => {
            AppError::invalid(stderr.trim())
        }
        other => other.into(),
    }
}

pub async fn write_file(path: PathBuf, bytes: Vec<u8>) -> AppResult<()> {
    blocking(move || {
        let directory = path.parent().expect("a written file lies in a directory");
        std::fs::create_dir_all(directory)?;
        commit(staged(directory, &bytes)?, &path, Placement::Over)
    })
    .await
}
