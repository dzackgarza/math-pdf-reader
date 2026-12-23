use std::collections::BTreeSet;
use std::sync::Arc;

use axum::body::Bytes;
use axum::Json;
use lockable::LockPool;
use rusqlite::Transaction;
use tokio::sync::{Notify, Semaphore};

use crate::ai::Ai;
use crate::config::{BucketConfig, THUMBNAIL_RENDERS};
use crate::contract::{
    from_json, BucketItem, BucketItemFile, Contract, ExportedItem, IndexExport, ItemFiling,
    LibraryPayload, LibraryPayloadUnreadableItem, MissingItem, Organization, ZoteroStatus,
};
use crate::database::{Database, Publishing};
use crate::error::{AppError, AppResult};
use crate::events::Events;
use crate::export::{concurrency, IndexExporter};
use crate::index::{IndexedItem, LibraryIndex};
use crate::legacy::Source;
use crate::organization::{
    filing_of, organization, read_document, removed_keys, stored_filing, unfiled,
};
use crate::send::zotero_status;
use crate::store::Store;
use crate::zotero::ZoteroWriteApi;

pub type Shared = Arc<AppState>;

pub struct AppState {
    pub config: BucketConfig,
    pub store: Store,
    pub index: Arc<LibraryIndex>,
    pub records: Arc<Database>,
    pub exporter: Arc<IndexExporter>,
    pub zotero: Arc<ZoteroWriteApi>,
    pub events: Events,
    pub ai: Ai,
    changed: Arc<Notify>,
    pub downloads: Semaphore,
    pub renders: Semaphore,
    pub sends: LockPool<String>,
    pub extractions: LockPool<String>,
}

impl AppState {
    pub fn new(config: BucketConfig) -> Shared {
        let changed = Arc::new(Notify::new());
        let records = Arc::new(Database::new(
            config.root.clone(),
            Source::Export(config.index_export.clone()),
            Arc::clone(&changed),
        ));
        let store = Store::configured(&config, Arc::clone(&records));
        let index = Arc::new(LibraryIndex::new(store.clone()));
        let exporter = Arc::new(IndexExporter::new(
            Arc::clone(&index),
            Arc::clone(&records),
            config.index_export.clone(),
        ));
        Arc::new(Self {
            index,
            records,
            ai: Ai::new(&config),
            exporter,
            changed,
            zotero: ZoteroWriteApi::start(&config.zotero_url),
            events: Events::new(),
            downloads: Semaphore::new(concurrency(&config.app.rebuild)),
            renders: Semaphore::new(THUMBNAIL_RENDERS),
            sends: LockPool::new(),
            extractions: LockPool::new(),
            store,
            config,
        })
    }

    pub(crate) fn changes(&self) -> Arc<Notify> {
        Arc::clone(&self.changed)
    }

    pub fn stored(&self) {
        self.changed.notify_one();
    }

    pub async fn remove(&self, key: &str) -> AppResult<()> {
        let _chat = self.ai.chats.lock().await;
        {
            let publishing = self.records.publishing().await?;
            self.store.remove(&publishing, key).await?;
        }
        self.ai.forget(key).await
    }

    pub async fn held_keys(&self, _publishing: &Publishing<'_>) -> AppResult<BTreeSet<String>> {
        let (removed, filed) = self
            .records
            .read(|connection| Ok((removed_keys(connection)?, organization(connection)?.items)))?;
        let exported = match read_document::<IndexExport>(self.exporter.export_file()).await? {
            Some(index) => index
                .items
                .into_iter()
                .map(|item| item.key.to_string())
                .collect(),
            None => Vec::new(),
        };
        let library = self.index.library().await?;
        let present: BTreeSet<String> =
            library
                .items
                .iter()
                .map(|item| item.stored.key.to_string())
                .chain(library.unreadable.iter().filter_map(|item| {
                    crate::layout::pdf_key(&item.file).map(|key| key.to_string())
                }))
                .collect();
        let promoted = self.index.missing_promotions(&present).await?;
        if let Some(unreadable) = promoted.unreadable.first() {
            return Err(AppError::store_failed(format!(
                "{}: {}",
                unreadable.file, unreadable.message
            )));
        }
        Ok(filed
            .into_keys()
            .map(|key| key.to_string())
            .chain(exported)
            .chain(
                promoted
                    .items
                    .into_iter()
                    .map(|item| item.stored.key.to_string()),
            )
            .filter(|key| !removed.contains(key))
            .collect())
    }

    pub async fn indexed(&self, key: &str) -> AppResult<Option<IndexedItem>> {
        self.store.item(key).await
    }

    pub async fn require(&self, key: &str) -> AppResult<IndexedItem> {
        let parsed = crate::layout::Key::parse(key).ok_or_else(|| AppError::unknown_item(key))?;
        let library = self.store.library().await?;
        if let Some(item) = library
            .items
            .into_iter()
            .find(|item| item.stored.key.as_str() == key)
        {
            return Ok(item);
        }
        let pdf = crate::layout::pdf_path(std::path::Path::new(""), &parsed);
        if let Some(file) = library
            .unreadable
            .into_iter()
            .find(|file| std::path::Path::new(&file.file) == pdf)
        {
            return Err(AppError::api(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                crate::contract::ApiErrorErrorKind::UnreadablePdf,
                format!("{}: {}", file.file, file.message),
            ));
        }
        Err(AppError::unknown_item(key))
    }

    pub async fn missing(
        &self,
        indexed: &[IndexedItem],
    ) -> AppResult<Vec<(ExportedItem, MissingItem)>> {
        let stored: BTreeSet<String> = indexed
            .iter()
            .map(|entry| entry.stored.key.to_string())
            .collect();
        self.exporter.missing(&stored).await
    }

    pub async fn payload_of(&self, organization: Organization) -> AppResult<LibraryPayload> {
        let library = self.store.library().await?;
        let missing = self.missing(&library.items).await?;
        Ok(LibraryPayload {
            items: library
                .items
                .iter()
                .map(|entry| {
                    let filing = filing_of(
                        &organization,
                        &entry.stored.key,
                        &entry.stored.provenance.captured_at,
                    );
                    bucket_item(entry, filing)
                })
                .collect::<AppResult<_>>()?,
            missing: missing.into_iter().map(|(_, shown)| shown).collect(),
            unreadable: library
                .unreadable
                .into_iter()
                .map(|file| LibraryPayloadUnreadableItem {
                    file: file.file.try_into().expect("a file name is never empty"),
                    message: file
                        .message
                        .try_into()
                        .expect("a read failure names its cause"),
                })
                .collect(),
            collections: organization.collections,
            saved_searches: organization.saved_searches,
            activity: organization.activity,
            preferences: organization.preferences,
        })
    }

    pub async fn payload(&self) -> AppResult<LibraryPayload> {
        self.payload_of(self.records.read(organization)?).await
    }

    pub async fn change(
        &self,
        update: impl FnOnce(&Transaction<'_>) -> AppResult<()>,
    ) -> AppResult<Json<LibraryPayload>> {
        let organization = self.records.write(|transaction| {
            update(transaction)?;
            organization(transaction)
        })?;
        Ok(Json(self.payload_of(organization).await?))
    }

    pub async fn change_items(
        &self,
        items: &[&str],
        update: impl FnOnce(&Transaction<'_>) -> AppResult<()>,
    ) -> AppResult<Json<LibraryPayload>> {
        self.change(|transaction| {
            self.store.require_all(items)?;
            update(transaction)
        })
        .await
    }

    pub fn filing(&self, indexed: &IndexedItem) -> AppResult<ItemFiling> {
        let filed = self
            .records
            .read(|connection| stored_filing(connection, &indexed.stored.key))?;
        Ok(filed.unwrap_or_else(|| unfiled(&indexed.stored.provenance.captured_at)))
    }

    pub fn item(&self, indexed: &IndexedItem) -> AppResult<BucketItem> {
        bucket_item(indexed, self.filing(indexed)?)
    }
}

fn bucket_item(indexed: &IndexedItem, filing: ItemFiling) -> AppResult<BucketItem> {
    let stored = &indexed.stored;
    let provenance = &stored.provenance;
    let zotero: ZoteroStatus =
        zotero_status(filing.zotero.as_ref(), &indexed.extraction, &filing.notes);
    Ok(BucketItem {
        id: stored.key.clone(),
        title: stored.title.text.clone(),
        title_source: stored.title.source,
        authors: stored.authors.clone(),
        year: stored.year,
        abstract_: stored.abstract_.clone(),
        tags: filing.tags,
        collections: filing.collections,
        notes: filing.notes,
        reading: filing.reading,
        source_check: filing.source_check,
        mirrors: filing.mirrors,
        source_lineage: indexed.source_lineage.clone().or(filing.source_lineage),
        extraction: indexed.extraction.clone(),
        enrichment_failure: if matches!(
            indexed.extraction,
            crate::contract::Extraction::None | crate::contract::Extraction::Unlabelled { .. }
        ) {
            match std::fs::read_to_string(
                indexed
                    .path
                    .with_file_name(crate::config::ENRICHMENT_FAILURE),
            ) {
                Ok(message) => Some(message),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                Err(error) => return Err(error.into()),
            }
        } else {
            None
        },
        zotero,
        date_added: provenance.captured_at.clone(),
        date_modified: filing.modified_at,
        provenance: provenance.clone(),
        file: BucketItemFile {
            path: indexed
                .path
                .to_string_lossy()
                .into_owned()
                .try_into()
                .expect("a stored PDF's path is not empty"),
            size_bytes: i64::try_from(indexed.size_bytes).map_err(AppError::internal)?,
        },
    })
}

pub fn parse_body<T: Contract>(body: &Bytes) -> AppResult<T> {
    from_json(body).map_err(|error| AppError::invalid(error.to_string()))
}
