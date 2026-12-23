use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use axum::body::Bytes;
use axum::http::StatusCode;
use clearurls::UrlCleaner;
use futures::{Stream, StreamExt};
use nix::fcntl::{renameat2, RenameFlags};
use sha2::{Digest, Sha256};
use tempfile::{NamedTempFile, TempPath};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::{Mutex, OwnedMutexGuard};
use tokio_util::io::ReaderStream;

use crate::config::{BucketConfig, PAGE_OUT_OF_RANGE_EXIT, PDF_HEADER_WINDOW};
use crate::contract::{
    ApiErrorErrorKind, NonEmpty, Provenance, SourceLineage, StoredItem, Timestamp, TitleSource,
};
use crate::error::{AppError, AppResult};
use crate::index::{stored_item, CachedRead, FileRead, Signature};
use crate::layout::{self, candidate_keys, is_pdf, Key};
use crate::python::{PdfFailure, Python};
use crate::sources::{digest, sha256};

static URL_CLEANER: LazyLock<UrlCleaner> =
    LazyLock::new(|| UrlCleaner::from_embedded_rules().expect("the embedded rules parse"));

pub(crate) fn transaction_token(key: &str) -> String {
    let encoded = hex::encode(key);
    if ".promotion-".len() + encoded.len() + 1 + 36 <= crate::config::NAME_MAX {
        encoded
    } else {
        sha256(key.as_bytes())
    }
}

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
}

pub(crate) struct Inner {
    pub(crate) root: PathBuf,
    pub(crate) python: Python,
    pub(crate) reads: Mutex<HashMap<String, CachedRead>>,
    placing: Mutex<()>,
    keys: std::sync::Mutex<HashMap<Key, Arc<Mutex<()>>>>,
    hashes: std::sync::Mutex<HashMap<Key, (Signature, String)>>,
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
        if start.elapsed() > Duration::from_secs(30) {
            return Err(std::io::Error::other(format!("{variable} timed out")));
        }
        std::thread::sleep(Duration::from_millis(10));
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

fn transfer_paper_artifacts(root: &Path, retired: &Path, key: &Key) -> std::io::Result<()> {
    transfer_paper_artifacts_to(root, retired, key, key)
}

fn transfer_paper_artifacts_to(
    root: &Path,
    retired: &Path,
    retired_key: &Key,
    current_key: &Key,
) -> std::io::Result<()> {
    let current = layout::document_dir(root, current_key);
    let old_dir = std::fs::File::open(retired)?;
    let current_dir = std::fs::File::open(&current)?;
    let pdf_name = format!("{retired_key}.pdf");
    let markdown_name = format!("{retired_key}.md");
    let extraction_name = format!("{retired_key}.extraction");
    for entry in std::fs::read_dir(retired)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == pdf_name.as_str()
            || name == markdown_name.as_str()
            || name == extraction_name.as_str()
        {
            continue;
        }
        renameat2(
            &old_dir,
            &entry.path(),
            &current_dir,
            &current.join(name),
            RenameFlags::RENAME_NOREPLACE,
        )
        .map_err(std::io::Error::from)?;
    }
    old_dir.sync_all()?;
    current_dir.sync_all()
}

pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> std::io::Result<T> + Send + 'static,
) -> AppResult<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(AppError::internal)?
        .map_err(AppError::store_failed)
}

async fn trash_all(paths: Vec<PathBuf>) -> AppResult<()> {
    tokio::task::spawn_blocking(move || trash::delete_all(paths))
        .await
        .map_err(AppError::internal)?
        .map_err(|error| AppError::store_failed(format!("cannot move to the trash: {error}")))
}

fn remove_empty_directory(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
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

fn file_name(path: &Path) -> String {
    path.file_name()
        .expect("a stored path names a file")
        .to_string_lossy()
        .into_owned()
}

impl Store {
    pub fn new(root: PathBuf, python: Python) -> Self {
        Self {
            inner: Arc::new(Inner {
                root,
                python,
                reads: Mutex::new(HashMap::new()),
                placing: Mutex::new(()),
                keys: std::sync::Mutex::new(HashMap::new()),
                hashes: std::sync::Mutex::new(HashMap::new()),
                metadata_writes: std::sync::Mutex::new(HashMap::new()),
            }),
        }
    }

    pub fn configured(config: &BucketConfig) -> Self {
        let timeout = Duration::from_secs(config.app.store.command_timeout_seconds.get());
        Self::new(
            config.root.clone(),
            Python::new(
                config.python_bin.clone(),
                config.process_env.clone(),
                timeout,
            ),
        )
    }

    pub fn root(&self) -> &Path {
        &self.inner.root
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
        Ok(self
            .items()
            .await?
            .into_iter()
            .map(|indexed| indexed.stored)
            .find(|stored| *stored.provenance.original_sha256 == original_sha256))
    }

    async fn already(&self, item: StoredItem) -> AppResult<Captured> {
        let key = Key::parse(&item.key).expect("an indexed key is a key");
        let stored_sha256 = sha256(&tokio::fs::read(layout::pdf_path(self.root(), &key)).await?);
        Ok(Captured {
            item,
            stored_sha256,
            existing: true,
        })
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
        if !upload.pdf.is_pdf() {
            return Err(not_a_pdf(
                "the bytes carry no %PDF- header in their first 1024 bytes",
            ));
        }
        if let Some(item) = self.holding(&upload.pdf.sha256).await? {
            return self.already(item).await;
        }
        let (embedded, stored_sha256) = self.prepare_capture(upload).await?;
        self.place_capture(upload, held, embedded, stored_sha256)
            .await
    }

    pub async fn replace_from_arxiv(
        &self,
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
        let item = stored_item(&key, *record);
        let root = self.root().to_path_buf();
        let key_for_swap = key.clone();
        let expected_sha256 = expected_sha256.to_string();
        let linked_for_metadata = linked_preferred.and_then(Key::parse);
        let linked_preferred = linked_preferred.map(str::to_string);
        let linked_sha256 = upload.pdf.sha256.clone();
        let (retired, transferred, linked_retired) = blocking(move || {
            let document = layout::document_dir(&root, &key_for_swap);
            let anchor_dir = root.join(format!(
                ".promotion-{}-{}",
                transaction_token(key_for_swap.as_str()),
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir(&anchor_dir)?;
            let pending = anchor_dir.join("pending.pdf");
            let anchor = anchor_dir.join("source.pdf");
            std::fs::hard_link(&output, &pending)?;
            std::fs::hard_link(&output, &anchor)?;
            std::fs::File::open(&anchor_dir)?.sync_all()?;
            std::fs::File::open(&root)?.sync_all()?;
            let staging = tempfile::Builder::new()
                .prefix(&format!(".replacement-{}-", transaction_token(key_for_swap.as_str())))
                .tempdir_in(&root)?;
            #[cfg(feature = "arxiv-fixtures")]
            test_gate("PDF_BUCKET_TEST_PROMOTION_CREATED")?;
            output.persist(staging.path().join(format!("{key_for_swap}.pdf")))
                .map_err(|failed| failed.error)?;
            std::fs::File::open(staging.path())?.sync_all()?;
            #[cfg(feature = "arxiv-fixtures")]
            test_gate("PDF_BUCKET_TEST_PROMOTION_PENDING")?;
            #[cfg(feature = "arxiv-fixtures")]
            test_gate("PDF_BUCKET_TEST_PROMOTION_BEFORE")?;
            let current_sha256 = sha256(&std::fs::read(layout::pdf_path(&root, &key_for_swap))?);
            if current_sha256 != expected_sha256 {
                return Err(std::io::Error::other(
                    "the original PDF changed during arXiv discovery",
                ));
            }
            if let Some(preferred) = linked_preferred.as_ref() {
                let preferred_key = Key::parse(preferred).expect("a linked item has a valid key");
                let current_linked = sha256(&std::fs::read(layout::pdf_path(&root, &preferred_key))?);
                if current_linked != linked_sha256 {
                    return Err(std::io::Error::other("the linked arXiv PDF changed during replacement"));
                }
                let preferred_dir = layout::document_dir(&root, &preferred_key);
                for entry in std::fs::read_dir(preferred_dir)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    if name == format!("{preferred_key}.pdf").as_str()
                        || name == format!("{preferred_key}.md").as_str()
                        || name == format!("{preferred_key}.extraction").as_str()
                    {
                        continue;
                    }
                    if document.join(name).try_exists()? {
                        return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "the linked arXiv item has an attachment with the same name as the original item"));
                    }
                }
            }
            let root_file = std::fs::File::open(&root)?;
            let linked_retired = if let Some(preferred) = linked_preferred.as_ref() {
                let key = Key::parse(preferred).expect("a linked item has a valid key");
                let old = layout::document_dir(&root, &key);
                let hidden = root.join(format!(".linked-retired-{}", uuid::Uuid::new_v4()));
                renameat2(&root_file, &old, &root_file, &hidden, RenameFlags::RENAME_NOREPLACE)
                    .map_err(std::io::Error::from)?;
                Some((hidden, old, key))
            } else {
                None
            };
            if let Err(error) = renameat2(&root_file, staging.path(), &root_file, &document, RenameFlags::RENAME_EXCHANGE) {
                if let Some((hidden, old, _)) = linked_retired.as_ref() {
                    renameat2(&root_file, hidden, &root_file, old, RenameFlags::RENAME_NOREPLACE)
                        .map_err(std::io::Error::from)?;
                }
                return Err(std::io::Error::from(error));
            }
            let retired = staging.keep();
            if let Err(error) = root_file.sync_all() {
                eprintln!("pdf-bucket: arXiv replacement committed but root sync failed: {error}");
            }
            if let Err(error) = std::fs::remove_file(&pending)
                .and_then(|()| std::fs::File::open(&anchor_dir)?.sync_all())
            {
                eprintln!("pdf-bucket: arXiv replacement committed but recovery anchor remains pending: {error}");
            }
            #[cfg(feature = "arxiv-fixtures")]
            if let Err(error) = test_gate("PDF_BUCKET_TEST_PROMOTION_AFTER") {
                eprintln!("pdf-bucket: arXiv replacement committed but test gate failed: {error}");
            }
            let transferred = match transfer_paper_artifacts(&root, &retired, &key_for_swap) {
                Ok(()) => true,
                Err(error) => {
                    eprintln!("pdf-bucket: arXiv replacement committed; paper artifacts remain in {}: {error}", retired.display());
                    false
                }
            };
            let linked_retired = linked_retired.map(|(hidden, _, key)| {
                let moved = match transfer_paper_artifacts_to(&root, &hidden, &key, &key_for_swap) {
                    Ok(()) => true,
                    Err(error) => {
                        eprintln!("pdf-bucket: linked arXiv artifacts remain in {}: {error}", hidden.display());
                        false
                    }
                };
                (hidden, moved)
            });
            Ok((retired, transferred, linked_retired))
        }).await?;
        if transferred {
            if let Err(error) = trash_all(vec![retired]).await {
                eprintln!("pdf-bucket: arXiv replacement committed but retiring the old directory failed: {error}");
            }
        }
        if let Some((hidden, moved)) = linked_retired {
            let preferred_key =
                linked_for_metadata.expect("a linked retirement has a preferred key");
            let preferred_pdf = hidden.join(format!("{preferred_key}.pdf"));
            let metadata = match self.read_records(&[preferred_pdf]).await?.pop() {
                Some(FileRead::Read(record)) => {
                    self.retire_linked_metadata(&preferred_key, &record.provenance)
                        .await
                }
                _ => Err(AppError::store_failed(
                    "the retired linked PDF cannot be read",
                )),
            };
            if let Err(error) = metadata {
                eprintln!(
                    "pdf-bucket: linked arXiv metadata cleanup remains in {}: {error:?}",
                    hidden.display()
                );
            } else if moved {
                if let Err(error) = trash_all(vec![hidden]).await {
                    eprintln!("pdf-bucket: linked arXiv directory remains hidden after replacement: {error}");
                }
            }
        }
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
        if let Some(item) = self.holding(original_sha256).await? {
            return self.already(item).await;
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
        let mut file = match tokio::fs::File::open(layout::pdf_path(self.root(), &key)).await {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let signature = Signature::of(&file.metadata().await?);
        let cached = self
            .inner
            .hashes
            .lock()
            .expect("the hash cache is never poisoned")
            .get(&key)
            .filter(|(seen, _)| *seen == signature)
            .map(|(_, sha)| sha.clone());
        let sha256 = match cached {
            Some(sha) => sha,
            None => {
                let mut bytes = Vec::new();
                file.read_to_end(&mut bytes).await?;
                file.rewind().await?;
                let sha = sha256(&bytes);
                self.inner
                    .hashes
                    .lock()
                    .expect("the hash cache is never poisoned")
                    .insert(key, (signature, sha.clone()));
                sha
            }
        };
        Ok(Some(OpenedPdf { file, sha256 }))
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

    pub async fn remove(&self, key: &str) -> AppResult<Vec<String>> {
        let key = self.existing_key(key)?;
        let _key = self.lock(&key).await;
        let root = self.root();
        let mut paths = vec![layout::document_dir(root, &key)];
        let names = paths.iter().map(|path| file_name(path)).collect();
        let expected = self.item(key.as_str()).await?.and_then(|item| {
            item.source_lineage
                .filter(|lineage| lineage.preferred_key.as_str() == key.as_str())
        });
        let (anchors, directories) = self
            .promotion_anchors(key.as_str(), expected.as_ref())
            .await?;
        paths.extend(anchors);
        let recovery_root = root.to_path_buf();
        blocking(move || crate::extraction_publication::recover(&recovery_root)).await?;
        trash_all(paths).await?;
        for directory in directories {
            remove_empty_directory(&directory)?;
        }
        Ok(names)
    }

    async fn promotion_anchors(
        &self,
        key: &str,
        expected: Option<&SourceLineage>,
    ) -> AppResult<(Vec<PathBuf>, Vec<PathBuf>)> {
        let root = self.root();
        let prefix = format!(".promotion-{}-", transaction_token(key));
        let mut anchors = Vec::new();
        let mut directories = Vec::new();
        for entry in std::fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = name.strip_prefix(&prefix) else {
                continue;
            };
            if uuid::Uuid::parse_str(id).is_err() || !entry.file_type()?.is_dir() {
                continue;
            }
            let directory = entry.path();
            if directory.join("pending.pdf").try_exists()? {
                continue;
            }
            let anchor = directory.join("source.pdf");
            let entries: Vec<_> = std::fs::read_dir(&directory)?.collect::<Result<_, _>>()?;
            if entries.len() != 1
                || !entries[0].file_type()?.is_file()
                || entries[0].path() != anchor
            {
                return Err(AppError::store_failed(format!(
                    "{} contains unexpected files",
                    directory.display()
                )));
            }
            let read = self
                .read_records(std::slice::from_ref(&anchor))
                .await?
                .pop();
            match read {
                Some(FileRead::Read(record))
                    if record.source_lineage.as_ref() == expected && expected.is_some() => {}
                _ => {
                    return Err(AppError::store_failed(format!(
                        "{} does not belong to {key}",
                        anchor.display()
                    )))
                }
            }
            anchors.push(anchor);
            directories.push(directory);
        }
        Ok((anchors, directories))
    }

    pub async fn forget_promotion(
        &self,
        key: &str,
        expected: Option<&SourceLineage>,
    ) -> AppResult<()> {
        let (anchors, directories) = self.promotion_anchors(key, expected).await?;
        trash_all(anchors).await?;
        for directory in directories {
            remove_empty_directory(&directory)?;
        }
        Ok(())
    }

    async fn retire_linked_metadata(
        &self,
        preferred_key: &Key,
        provenance: &Provenance,
    ) -> AppResult<()> {
        let root = self.root();
        let organization_path = crate::organization::organization_file(root);
        let organization = crate::organization::read_organization(&organization_path).await?;
        if let Some(filing) = crate::organization::filing(&organization, preferred_key.as_str()) {
            let mut empty = crate::organization::unfiled(&provenance.captured_at);
            empty.modified_at = filing.modified_at.clone();
            empty.source_lineage = filing.source_lineage.clone();
            if filing != &empty {
                return Err(AppError::store_failed(
                    "the retired linked item has filing that requires reconciliation",
                ));
            }
        }
        let removed_path = crate::organization::removed_file(root);
        let mut removed =
            crate::organization::read_document::<crate::contract::RemovedKeys>(&removed_path)
                .await?
                .unwrap_or_else(|| crate::contract::RemovedKeys {
                    version: 1.try_into().expect("1 is the removed keys version"),
                    keys: Vec::new(),
                });
        if !removed
            .keys
            .iter()
            .any(|key| key.as_str() == preferred_key.as_str())
        {
            removed.keys.push(
                preferred_key
                    .as_str()
                    .to_string()
                    .try_into()
                    .expect("a key is nonempty"),
            );
            crate::organization::write_json(&removed_path, &removed).await?;
        }
        if crate::organization::filing(&organization, preferred_key.as_str()).is_some() {
            let next = crate::organization::remove_item(organization, preferred_key.as_str());
            crate::organization::write_json(&organization_path, &next).await?;
        }
        Ok(())
    }

    async fn clean_pending_linked_retirements(&self) -> AppResult<()> {
        let root = self.root();
        for entry in std::fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(transaction) = name.strip_prefix(".linked-retired-") else {
                continue;
            };
            if uuid::Uuid::parse_str(transaction).is_err() || !entry.file_type()?.is_dir() {
                continue;
            }
            let hidden = entry.path();
            let pdfs: Vec<_> = std::fs::read_dir(&hidden)?
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .filter(|child| child.file_name().to_string_lossy().ends_with(".pdf"))
                .map(|child| child.path())
                .collect();
            let reads = self.read_records(&pdfs).await?;
            let linked: Vec<_> = pdfs
                .into_iter()
                .zip(reads)
                .filter_map(|(path, read)| {
                    let FileRead::Read(record) = read else {
                        return None;
                    };
                    let lineage = record.source_lineage.as_ref()?;
                    let preferred = Key::parse(lineage.preferred_key.as_str())?;
                    let original = Key::parse(lineage.original_key.as_str())?;
                    (original != preferred
                        && path.file_name()?.to_str()? == format!("{preferred}.pdf"))
                    .then_some((record, original, preferred))
                })
                .collect();
            let [(preferred_record, original_key, preferred_key)] = linked.as_slice() else {
                continue;
            };
            let current_pdf = layout::pdf_path(root, original_key);
            if !current_pdf.try_exists()? {
                continue;
            }
            let Some(FileRead::Read(current_record)) =
                self.read_records(&[current_pdf]).await?.pop()
            else {
                continue;
            };
            let Some(old_lineage) = preferred_record.source_lineage.as_ref() else {
                continue;
            };
            if old_lineage.original_key.as_str() != original_key.as_str()
                || old_lineage.preferred_key.as_str() != preferred_key.as_str()
            {
                continue;
            }
            if current_record.provenance == old_lineage.original_provenance {
                let restored = layout::document_dir(root, preferred_key);
                if !restored.try_exists()? {
                    std::fs::rename(&hidden, restored)?;
                    std::fs::File::open(root)?.sync_all()?;
                }
                continue;
            }
            let committed = current_record
                .source_lineage
                .as_ref()
                .is_some_and(|lineage| {
                    lineage.original_key.as_str() == original_key.as_str()
                        && lineage.preferred_key.as_str() == original_key.as_str()
                        && lineage.original_provenance == old_lineage.original_provenance
                        && lineage.discovered_source_url == old_lineage.discovered_source_url
                });
            if committed {
                transfer_paper_artifacts_to(root, &hidden, preferred_key, original_key)?;
                self.retire_linked_metadata(preferred_key, &preferred_record.provenance)
                    .await?;
                trash_all(vec![hidden]).await?;
            }
        }
        Ok(())
    }

    pub(crate) async fn clean_pending_promotions(&self) -> AppResult<()> {
        let root = self.root();
        for entry in std::fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(name) = name.strip_prefix(".promotion-") else {
                continue;
            };
            let Some((token, transaction)) = name.split_once('-') else {
                continue;
            };
            if uuid::Uuid::parse_str(transaction).is_err() || !entry.file_type()?.is_dir() {
                continue;
            }
            let directory = entry.path();
            let entries: Vec<_> = std::fs::read_dir(&directory)?.collect::<Result<_, _>>()?;
            if entries.is_empty() {
                remove_empty_directory(&directory)?;
                std::fs::File::open(root)?.sync_all()?;
                continue;
            }
            let pending = directory.join("pending.pdf");
            let anchor = directory.join("source.pdf");
            if entries.len() > 2
                || !entries.iter().all(|file| {
                    (file.path() == pending || file.path() == anchor)
                        && file.file_type().is_ok_and(|kind| kind.is_file())
                })
                || !pending.try_exists()?
            {
                continue;
            }
            let read = self
                .read_records(std::slice::from_ref(&pending))
                .await?
                .pop();
            let Some(FileRead::Read(pending_record)) = read else {
                continue;
            };
            let Some(lineage) = pending_record.source_lineage.as_ref() else {
                continue;
            };
            let key = lineage.preferred_key.as_str();
            if transaction_token(key) != token
                || Key::parse(key).is_none()
                || lineage.discovered_source_url != pending_record.provenance.pdf_url
            {
                continue;
            }
            let current = layout::pdf_path(root, &Key::parse(key).expect("the key was validated"));
            let committed = if current.try_exists()? {
                matches!(self.read_records(&[current]).await?.pop(), Some(FileRead::Read(record))
                    if record.provenance == pending_record.provenance
                        && record.source_lineage == pending_record.source_lineage)
            } else {
                let prefix = format!(".replacement-{}-", transaction_token(key));
                let mut committed = false;
                for hidden in std::fs::read_dir(root)? {
                    let hidden = hidden?;
                    if !hidden.file_name().to_string_lossy().starts_with(&prefix) {
                        continue;
                    }
                    let original = hidden.path().join(format!("{key}.pdf"));
                    if !original.try_exists()? {
                        continue;
                    }
                    committed = matches!(
                        self.read_records(&[original]).await?.pop(),
                        Some(FileRead::Read(record)) if pending_record.source_lineage.as_ref()
                            .is_some_and(|lineage| lineage.original_provenance == record.provenance)
                    );
                    if committed {
                        break;
                    }
                }
                committed
            };
            if committed {
                std::fs::remove_file(&pending)?;
                std::fs::File::open(&directory)?.sync_all()?;
                continue;
            }
            if anchor.try_exists()? {
                let pending_metadata = std::fs::metadata(&pending)?;
                let anchor_metadata = std::fs::metadata(&anchor)?;
                if pending_metadata.dev() != anchor_metadata.dev()
                    || pending_metadata.ino() != anchor_metadata.ino()
                {
                    continue;
                }
                std::fs::remove_file(&anchor)?;
            }
            std::fs::remove_file(&pending)?;
            remove_empty_directory(&directory)?;
            std::fs::File::open(root)?.sync_all()?;
        }
        self.clean_pending_replacements().await
    }

    pub(crate) async fn clean_pending_replacements(&self) -> AppResult<()> {
        let root = self.root();
        for entry in std::fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some((token, _suffix)) = name
                .strip_prefix(".replacement-")
                .and_then(|rest| rest.split_once('-'))
            else {
                continue;
            };
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let hidden = entry.path();
            let entries: Vec<_> = std::fs::read_dir(&hidden)?.collect::<Result<_, _>>()?;
            if entries.is_empty() {
                trash_all(vec![hidden]).await?;
                continue;
            }
            let matching: Vec<_> = entries
                .into_iter()
                .filter_map(|file| {
                    let name = file.file_name();
                    let stem = std::path::Path::new(&name).file_stem()?.to_str()?;
                    let key = Key::parse(stem)?;
                    (name.to_str()? == format!("{key}.pdf")
                        && transaction_token(key.as_str()) == token)
                        .then_some((key, file.path()))
                })
                .collect();
            let [(key, hidden_pdf)] = matching.as_slice() else {
                continue;
            };
            let current_pdf = layout::pdf_path(root, key);
            if !current_pdf.try_exists()? {
                continue;
            }
            let reads = self
                .read_records(&[hidden_pdf.clone(), current_pdf])
                .await?;
            let [FileRead::Read(hidden_record), FileRead::Read(current_record)] = reads.as_slice()
            else {
                return Err(AppError::store_failed(format!(
                    "cannot classify interrupted replacement {}",
                    hidden.display()
                )));
            };
            let precommit = hidden_record
                .source_lineage
                .as_ref()
                .is_some_and(|lineage| {
                    lineage.preferred_key.as_str() == key.as_str()
                        && lineage.original_key.as_str() == key.as_str()
                        && lineage.original_provenance == current_record.provenance
                });
            let committed = current_record
                .source_lineage
                .as_ref()
                .is_some_and(|lineage| {
                    lineage.preferred_key.as_str() == key.as_str()
                        && lineage.original_key.as_str() == key.as_str()
                        && lineage.original_provenance == hidden_record.provenance
                });
            if committed {
                transfer_paper_artifacts(root, &hidden, key)?;
            } else if !precommit {
                return Err(AppError::store_failed(format!(
                    "{} does not match the current paper",
                    hidden.display()
                )));
            }
            trash_all(vec![hidden]).await?;
        }
        self.clean_pending_linked_retirements().await
    }

    pub async fn place_extraction(
        &self,
        key: &str,
        expected_provenance: &Provenance,
        markdown: PathBuf,
        artifacts: Option<PathBuf>,
    ) -> AppResult<()> {
        let key = self.existing_key(key)?;
        let _key = self.lock(&key).await;
        let current = self.item(key.as_str()).await?;
        if current.as_ref().map(|item| &item.stored.provenance) != Some(expected_provenance) {
            return Err(AppError::api(
                StatusCode::CONFLICT,
                ApiErrorErrorKind::StoreFailed,
                format!("{key}.pdf changed while its extraction ran"),
            ));
        }
        let root = self.root().to_path_buf();
        let failure = layout::document_dir(&root, &key).join(crate::config::ENRICHMENT_FAILURE);
        blocking(move || {
            crate::extraction_publication::publish(&root, &key, &markdown, artifacts.as_deref())
        })
        .await?;
        if failure.exists() {
            trash_all(vec![failure]).await?;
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
