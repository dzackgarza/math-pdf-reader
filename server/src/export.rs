use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures::future::join_all;
use tokio::sync::{watch, Notify, Semaphore};

use crate::contract::{
    AppConfigRebuild, ExportedItem, ExportedItemTitle, Extraction, ExtractionRecord,
    ExtractionRecordExtractedFilesItem, ExtractionRecordExtractedMarkdown,
    ExtractionRecordExtractedSourceKind, ExtractionRecordUnlabelledFilesItem,
    ExtractionRecordUnlabelledMarkdown, IndexExport, IndexExportState, MissingItem, Organization,
    RebuildOutcome, Timestamp,
};
use crate::database::{records_file, Database};
use crate::error::{AppError, AppResult};
use crate::index::{IndexedItem, LibraryIndex};
use crate::legacy::exported_filing;
use crate::organization::{
    filing_of, holds_filing, insert_organization, organization, read_document, removed_keys,
    withdraw_removed, write_json,
};
use crate::publication;
use crate::sessions::{insert_sessions, sessions};
use crate::sources::{rebuild_item, RecoverableItem};
use crate::store::Store;

pub async fn read_index_export(export_file: &Path) -> AppResult<IndexExport> {
    read_document(export_file)
        .await?
        .ok_or_else(|| AppError::internal(format!("{} does not exist", export_file.display())))
}

pub enum ExportOutcome {
    Written(IndexExport),
    Refused(Vec<String>),
}

fn extraction_record(key: &str, extraction: &Extraction) -> ExtractionRecord {
    match extraction {
        Extraction::None => ExtractionRecord::None,
        Extraction::Extracted {
            markdown,
            files,
            source_kind,
            authoritative,
        } => ExtractionRecord::Extracted {
            source_kind: match source_kind {
                crate::contract::ExtractionExtractedSourceKind::ArxivLatex => {
                    ExtractionRecordExtractedSourceKind::ArxivLatex
                }
                crate::contract::ExtractionExtractedSourceKind::Ocr => {
                    ExtractionRecordExtractedSourceKind::Ocr
                }
                crate::contract::ExtractionExtractedSourceKind::DocumentStructure => {
                    ExtractionRecordExtractedSourceKind::DocumentStructure
                }
            },
            authoritative: *authoritative,
            markdown: markdown
                .as_ref()
                .map(|markdown| ExtractionRecordExtractedMarkdown {
                    name: markdown.name.clone(),
                    size_bytes: markdown.size_bytes,
                }),
            files: files
                .iter()
                .map(|file| ExtractionRecordExtractedFilesItem {
                    name: format!("{key}.extraction/{}", *file.name)
                        .try_into()
                        .expect("an artifact name is not empty"),
                    size_bytes: file.size_bytes,
                })
                .collect(),
        },
        Extraction::Unlabelled {
            reason,
            markdown,
            files,
        } => ExtractionRecord::Unlabelled {
            reason: reason.clone(),
            markdown: ExtractionRecordUnlabelledMarkdown {
                name: markdown.name.clone(),
                size_bytes: markdown.size_bytes,
            },
            files: files
                .iter()
                .map(|file| ExtractionRecordUnlabelledFilesItem {
                    name: format!("{key}.extraction/{}", *file.name)
                        .try_into()
                        .expect("an artifact name is not empty"),
                    size_bytes: file.size_bytes,
                })
                .collect(),
        },
    }
}

fn exported(indexed: IndexedItem, organization: &Organization) -> ExportedItem {
    let item = indexed.stored;
    let mut filing = filing_of(organization, &item.key, &item.provenance.captured_at);
    if let Some(lineage) = indexed.source_lineage {
        filing.source_lineage = Some(lineage);
    }
    ExportedItem {
        filing,
        extraction: extraction_record(&item.key, &indexed.extraction),
        key: item.key,
        provenance: item.provenance,
        title: ExportedItemTitle {
            text: item.title.text,
            source: item.title.source,
        },
        authors: item.authors,
        year: item.year,
        abstract_: item.abstract_,
    }
}

pub async fn export_index(
    records: &Database,
    index: &LibraryIndex,
    export_file: &Path,
) -> AppResult<ExportOutcome> {
    let (stored, promoted_missing, removed, organization, sessions) = {
        let publishing = records.publishing().await?;
        index.clean_pending_promotions(&publishing).await?;
        let library = index.library().await?;
        let present: BTreeSet<String> = library
            .items
            .iter()
            .map(|item| item.stored.key.to_string())
            .chain(library.unreadable.iter().filter_map(|item| {
                crate::layout::pdf_key(item.file.rsplit('/').next().unwrap_or(&item.file))
                    .map(|key| key.to_string())
            }))
            .collect();
        let missing = index.missing_promotions(&present).await?;
        if let Some(unreadable) = missing.unreadable.first() {
            return Err(AppError::store_failed(format!(
                "{}: {}",
                unreadable.file, unreadable.message
            )));
        }
        records.read(|connection| {
            Ok((
                library.items,
                missing.items,
                removed_keys(connection)?,
                organization(connection)?,
                sessions(connection)?,
            ))
        })?
    };
    if let Some(previous) = read_document::<IndexExport>(export_file).await? {
        let keys: BTreeSet<&str> = stored
            .iter()
            .chain(promoted_missing.iter())
            .map(|item| item.stored.key.as_str())
            .collect();
        let missing: Vec<String> = previous
            .items
            .iter()
            .map(|item| item.key.to_string())
            .filter(|key| !keys.contains(key.as_str()) && !removed.contains(key))
            .collect();
        if !missing.is_empty() {
            return Ok(ExportOutcome::Refused(missing));
        }
    }
    let mut items: Vec<_> = stored
        .into_iter()
        .chain(
            promoted_missing
                .into_iter()
                .filter(|item| !removed.contains(item.stored.key.as_str())),
        )
        .map(|indexed| exported(indexed, &organization))
        .collect();
    items.sort_by(|left, right| left.key.cmp(&right.key));
    let index = IndexExport {
        version: 3.try_into().expect("3 is the index export's version"),
        sessions,
        items,
        collections: organization.collections,
        saved_searches: organization.saved_searches,
        activity: organization.activity,
        preferences: organization.preferences,
    };
    let directory = export_file
        .parent()
        .expect("the index export file lies in a directory");
    tokio::fs::create_dir_all(directory).await?;
    write_json(export_file, &index).await?;
    let listed: BTreeSet<String> = index
        .items
        .iter()
        .map(|item| item.key.to_string())
        .collect();
    let dropped: BTreeSet<String> = removed.difference(&listed).cloned().collect();
    if !dropped.is_empty() {
        records.transact(|transaction| {
            for key in &dropped {
                withdraw_removed(transaction, key)?;
            }
            Ok(())
        })?;
    }
    Ok(ExportOutcome::Written(index))
}

pub async fn import_index(records: &Database, export_file: &Path) -> AppResult<usize> {
    let index = read_index_export(export_file).await?;
    let filing = exported_filing(&index);
    let filed = filing.items.len();
    if records.created_from_export()? {
        return Ok(filed);
    }
    records.write(|transaction| {
        if holds_filing(&organization(transaction)?) {
            return Err(AppError::internal(format!(
                "{} holds filing; import only into a store without filing",
                records_file(records.root()).display()
            )));
        }
        insert_organization(transaction, &filing)?;
        let known: BTreeSet<_> = sessions(transaction)?
            .into_iter()
            .map(|session| session.id)
            .collect();
        let new: Vec<_> = index
            .sessions
            .iter()
            .filter(|session| !known.contains(&session.id))
            .cloned()
            .collect();
        insert_sessions(transaction, &new)
    })?;
    Ok(filed)
}

pub fn recoverable(item: &ExportedItem) -> RecoverableItem {
    RecoverableItem {
        key: item.key.to_string(),
        provenance: item.provenance.clone(),
        source_lineage: item
            .filing
            .source_lineage
            .as_ref()
            .filter(|lineage| lineage.preferred_key == item.key)
            .cloned(),
        title: item.title.text.to_string(),
        title_source: item.title.source,
        authors: item
            .authors
            .iter()
            .map(|author| author.to_string())
            .collect(),
        year: item.year,
        abstract_: item.abstract_.as_ref().map(|text| text.to_string()),
        mirrors: item
            .filing
            .mirrors
            .iter()
            .map(|mirror| mirror.url.clone())
            .collect(),
    }
}

pub async fn rebuild_cache(
    store: &Store,
    export_file: &Path,
    settings: &AppConfigRebuild,
) -> AppResult<Vec<RebuildOutcome>> {
    tokio::fs::create_dir_all(store.root()).await?;
    let index = read_index_export(export_file).await?;
    let downloads = Semaphore::new(concurrency(settings));
    Ok(join_all(index.items.iter().map(|item| async {
        let _slot = downloads.acquire().await.expect("the semaphore stays open");
        rebuild_item(store, &recoverable(item), settings).await
    }))
    .await)
}

pub fn concurrency(settings: &AppConfigRebuild) -> usize {
    usize::try_from(settings.concurrent_downloads.get()).expect("a download count fits in usize")
}

pub struct IndexExporter {
    index: Arc<LibraryIndex>,
    records: Arc<Database>,
    export_file: PathBuf,
    state: watch::Sender<IndexExportState>,
}

fn file_text(file: &Path) -> crate::contract::NonEmpty {
    file.to_string_lossy()
        .into_owned()
        .try_into()
        .expect("the index export's path is not empty")
}

impl IndexExporter {
    pub fn new(index: Arc<LibraryIndex>, records: Arc<Database>, export_file: PathBuf) -> Self {
        let (state, _) = watch::channel(IndexExportState::Pending {
            file: file_text(&export_file),
        });
        Self {
            index,
            records,
            export_file,
            state,
        }
    }

    pub fn start(self: &Arc<Self>, changed: Arc<Notify>) {
        let running = Arc::clone(self);
        changed.notify_one();
        tokio::spawn(async move {
            loop {
                changed.notified().await;
                running.export().await;
            }
        });
    }

    pub fn export_file(&self) -> &Path {
        &self.export_file
    }

    pub fn state(&self) -> IndexExportState {
        self.state.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<IndexExportState> {
        self.state.subscribe()
    }

    async fn export(&self) {
        let file = file_text(&self.export_file);
        let state = match export_index(&self.records, &self.index, &self.export_file).await {
            Ok(ExportOutcome::Written(index)) => IndexExportState::Written {
                file,
                written_at: Timestamp::now(),
                items: i64::try_from(index.items.len()).expect("an item count fits in i64"),
            },
            Ok(ExportOutcome::Refused(missing)) => IndexExportState::Refused {
                file,
                missing: missing
                    .iter()
                    .map(|key| key.as_str().try_into().expect("a key is not empty"))
                    .collect(),
            },
            Err(error) => IndexExportState::Failed {
                file,
                message: format!("{error:?}")
                    .try_into()
                    .expect("an error's text is not empty"),
            },
        };
        if matches!(
            state,
            IndexExportState::Refused { .. } | IndexExportState::Failed { .. }
        ) {
            eprintln!(
                "pdf-bucket: the index export was not written: {}",
                serde_json::json!(state)
            );
        }
        self.state.send_replace(state);
    }

    pub async fn missing(
        &self,
        stored: &BTreeSet<String>,
    ) -> AppResult<Vec<(ExportedItem, MissingItem)>> {
        let removed = self.records.read(removed_keys)?;
        let Some(index) = read_document::<IndexExport>(&self.export_file).await? else {
            return Ok(Vec::new());
        };
        Ok(index
            .items
            .into_iter()
            .filter(|item| {
                !stored.contains(item.key.as_str()) && !removed.contains(item.key.as_str())
            })
            .map(|item| {
                let shown = MissingItem {
                    key: item.key.clone(),
                    title: item.title.text.clone(),
                    authors: item.authors.clone(),
                    provenance: item.provenance.clone(),
                    mirrors: item
                        .filing
                        .mirrors
                        .iter()
                        .map(|mirror| mirror.url.clone())
                        .collect(),
                };
                (item, shown)
            })
            .collect())
    }
}

pub async fn forget_missing(store: &Store, export_file: &Path, key: &str) -> AppResult<()> {
    let index = read_document::<IndexExport>(export_file)
        .await?
        .ok_or_else(|| AppError::unknown_item(key))?;
    let item = index
        .items
        .iter()
        .find(|item| *item.key == key)
        .ok_or_else(|| AppError::unknown_item(key))?;
    let lineage = item
        .filing
        .source_lineage
        .as_ref()
        .filter(|lineage| lineage.preferred_key.as_str() == key);
    let records = store.records();
    let publishing = records.publishing().await?;
    if store.pdf_path(key)?.is_some() {
        return Err(AppError::invalid(format!(
            "{key} has a stored PDF; delete the item instead"
        )));
    }
    let removal = store.promotion_removal(key, lineage).await?;
    publication::forget(records, &publishing, key, &removal)
}
