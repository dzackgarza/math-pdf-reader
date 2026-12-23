use std::cmp::Ordering;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::{Json, Router};

use crate::app::origin;
use crate::contract::{
    ApiErrorErrorKind, Extraction, ExtractionExtractedSourceKind, ExtractionOutcome, ImportMethod,
    ItemNote, LibraryPayload, Organization, Provenance, SendAndExtractResponse, SendMethod,
    SendResponse, SendResponsePerformedItem, SendStep, SendTarget, Timestamp, ZoteroRecord,
    ZoteroRecordPendingReplacement, ZoteroStatus, ZoteroStatusSentPendingItem,
};
use crate::error::{AppError, AppResult};
use crate::extractions::extract_by_chain;
use crate::index::IndexedItem;
use crate::layout;
use crate::organization::{filing_of, kept_offline, non_empty, set_zotero_record};
use crate::reader::pdf_url_path;
use crate::state::Shared;
use crate::zotero::{note_html, SelectedCollection};

#[derive(Clone, Copy)]
enum Step<'a> {
    Fields,
    Pdf,
    Markdown,
    Source,
    Note(&'a ItemNote),
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Fields,
    Pdf,
    Markdown,
    Source,
    Notes,
}

impl Step<'_> {
    fn kind(self) -> Kind {
        match self {
            Step::Fields => Kind::Fields,
            Step::Pdf => Kind::Pdf,
            Step::Markdown => Kind::Markdown,
            Step::Source => Kind::Source,
            Step::Note(_) => Kind::Notes,
        }
    }

    fn done_by(self, done: &SendStep) -> bool {
        match (self, done) {
            (Step::Fields, SendStep::Fields)
            | (Step::Pdf, SendStep::Pdf { .. })
            | (Step::Markdown, SendStep::Markdown { .. })
            | (Step::Source, SendStep::Source { .. }) => true,
            (Step::Note(note), SendStep::Note { note_id, .. }) => note.id == *note_id,
            _ => false,
        }
    }
}

fn steps_owed<'a>(
    method: SendMethod,
    extraction: &Extraction,
    notes: &'a [ItemNote],
) -> Vec<Step<'a>> {
    if method == SendMethod::StandaloneAttachment {
        return vec![Step::Pdf];
    }
    let mut steps = vec![Step::Fields, Step::Pdf];
    match extraction {
        Extraction::Extracted {
            source_kind: ExtractionExtractedSourceKind::ArxivLatex,
            ..
        } => steps.push(Step::Source),
        Extraction::Extracted {
            markdown: Some(_), ..
        }
        | Extraction::Unlabelled { .. } => steps.push(Step::Markdown),
        _ => {}
    }
    steps.extend(notes.iter().map(Step::Note));
    steps
}

fn pending_steps<'a>(
    record: &ZoteroRecord,
    extraction: &Extraction,
    notes: &'a [ItemNote],
) -> Vec<Step<'a>> {
    steps_owed(record.method, extraction, notes)
        .into_iter()
        .filter(|step| !record.steps.iter().any(|done| step.done_by(done)))
        .collect()
}

fn kinds(steps: &[Step]) -> Vec<Kind> {
    let mut kinds: Vec<Kind> = Vec::new();
    for kind in steps.iter().map(|step| step.kind()) {
        if !kinds.contains(&kind) {
            kinds.push(kind);
        }
    }
    kinds
}

pub fn zotero_status(
    record: Option<&ZoteroRecord>,
    extraction: &Extraction,
    notes: &[ItemNote],
) -> ZoteroStatus {
    match record {
        None => ZoteroStatus::Unsent,
        Some(record) => ZoteroStatus::Sent {
            pending: kinds(&pending_steps(record, extraction, notes))
                .into_iter()
                .map(|kind| match kind {
                    Kind::Fields => ZoteroStatusSentPendingItem::Fields,
                    Kind::Pdf => ZoteroStatusSentPendingItem::Pdf,
                    Kind::Markdown => ZoteroStatusSentPendingItem::Markdown,
                    Kind::Source => ZoteroStatusSentPendingItem::Source,
                    Kind::Notes => ZoteroStatusSentPendingItem::Notes,
                })
                .collect(),
            record: record.clone(),
        },
    }
}

pub fn import_url(origin: &str, provenance: &Provenance, key: &str) -> String {
    if provenance.pdf_url.starts_with("http://") || provenance.pdf_url.starts_with("https://") {
        return provenance.pdf_url.clone();
    }
    format!("{origin}{}", pdf_url_path(key))
}

async fn find_or_create(
    state: &Shared,
    origin: &str,
    indexed: &IndexedItem,
) -> AppResult<(ZoteroRecord, bool, SendTarget)> {
    let stored = &indexed.stored;
    let collection = state.zotero.selected_collection().await?;
    let imported = state
        .zotero
        .import_from_url(
            &import_url(origin, &stored.provenance, &stored.key),
            collection.as_ref().map(|selected| selected.key.as_str()),
        )
        .await?;
    let record = ZoteroRecord {
        item_key: non_empty(&imported.item_key),
        pending_collection_key: None,
        pending_replacement: None,
        sent_at: Timestamp::now(),
        method: match imported.method {
            ImportMethod::WebTranslator => SendMethod::WebTranslator,
            ImportMethod::PageMetadata => SendMethod::PageMetadata,
            ImportMethod::Identifier => SendMethod::Identifier,
            ImportMethod::PublishedBibtex => SendMethod::PublishedBibtex,
            ImportMethod::ExternalService => SendMethod::ExternalService,
            ImportMethod::PdfRecognition => SendMethod::PdfRecognition,
        },
        steps: Vec::new(),
    };
    Ok((record, !imported.existing, target_of(collection)))
}

async fn attach_copy(state: &Shared, item_key: &str, indexed: &IndexedItem) -> AppResult<String> {
    let bytes = tokio::fs::read(&indexed.path).await?;
    let name = format!("{}.pdf", indexed.stored.key.as_str());
    state
        .zotero
        .attach_bytes(item_key, &name, "Full Text PDF", &bytes)
        .await
}

async fn zotero_annotations(state: &Shared, attachment_key: &str) -> AppResult<u64> {
    let items = state.zotero.annotation_items(attachment_key).await?;
    let file = state.zotero.attachment_file(attachment_key).await?;
    Ok(items.max(state.store.annotations(&file).await?))
}

async fn finish_replacement(state: &Shared, key: &str, record: &mut ZoteroRecord) -> AppResult<()> {
    let Some(ZoteroRecordPendingReplacement {
        attachment_key,
        replaced_key,
    }) = record.pending_replacement.take()
    else {
        return Ok(());
    };
    let held = state.zotero.pdfs(&record.item_key).await?;
    if held.contains(&attachment_key) && held.contains(&replaced_key) {
        let replaced = zotero_annotations(state, &replaced_key).await?;
        let fewer = match replaced.cmp(&zotero_annotations(state, &attachment_key).await?) {
            Ordering::Greater => &attachment_key,
            Ordering::Equal | Ordering::Less => &replaced_key,
        };
        state.zotero.trash_item(fewer).await?;
    }
    save(state, key, record).await?;
    Ok(())
}

async fn one_pdf(
    state: &Shared,
    record: &mut ZoteroRecord,
    indexed: &IndexedItem,
) -> AppResult<String> {
    let key = indexed.stored.key.as_str();
    finish_replacement(state, key, record).await?;
    let item_key = record.item_key.as_str();
    let held = state.zotero.pdfs(item_key).await?;
    let zotero_pdf = match held.as_slice() {
        [] => return attach_copy(state, item_key, indexed).await,
        [one] => one,
        several => {
            return Err(AppError::Zotero(format!(
                "Zotero's item {item_key} holds {} PDFs where a work holds one: keep one, then send again",
                several.len()
            )))
        }
    };
    let ours = state.store.annotations(&indexed.path).await?;
    if ours <= zotero_annotations(state, zotero_pdf).await? {
        return Ok(zotero_pdf.clone());
    }
    let attachment = attach_copy(state, item_key, indexed).await?;
    record.pending_replacement = Some(ZoteroRecordPendingReplacement {
        attachment_key: non_empty(&attachment),
        replaced_key: non_empty(zotero_pdf),
    });
    save(state, key, record).await?;
    state.zotero.trash_item(zotero_pdf).await?;
    record.pending_replacement = None;
    Ok(attachment)
}

async fn perform(
    state: &Shared,
    step: Step<'_>,
    record: &mut ZoteroRecord,
    indexed: &IndexedItem,
) -> AppResult<SendStep> {
    let item_key = record.item_key.as_str();
    let key = indexed.stored.key.as_str();
    let provenance = &indexed.stored.provenance;
    let attached = |attachment: String| non_empty(&attachment);
    Ok(match step {
        Step::Fields => {
            state
                .zotero
                .set_url_and_access_date(item_key, &provenance.pdf_url, &provenance.captured_at)
                .await?;
            SendStep::Fields
        }
        Step::Pdf => SendStep::Pdf {
            attachment_key: attached(one_pdf(state, record, indexed).await?),
        },
        Step::Markdown | Step::Source => {
            let parsed = layout::Key::parse(key).expect("an indexed key is a key");
            let source = matches!(step, Step::Source);
            let (name, path) = if source {
                (
                    "source.eprint".to_owned(),
                    layout::extraction_dir(&state.config.root, &parsed).join("source.eprint"),
                )
            } else {
                (
                    format!("{item_key}_extracted.md"),
                    layout::markdown_path(&state.config.root, &parsed),
                )
            };
            let bytes = tokio::fs::read(path).await?;
            let attachment_key = attached(
                state
                    .zotero
                    .attach_bytes(item_key, &name, &name, &bytes)
                    .await?,
            );
            if source {
                SendStep::Source { attachment_key }
            } else {
                SendStep::Markdown { attachment_key }
            }
        }
        Step::Note(note) => {
            let note_key = state
                .zotero
                .attach_note(item_key, &note_html(&note.note))
                .await?;
            SendStep::Note {
                note_id: note.id.clone(),
                note_key: non_empty(&note_key),
            }
        }
    })
}

async fn remove(state: &Shared, key: &str) -> AppResult<Organization> {
    state.remove(key).await
}

async fn save(state: &Shared, key: &str, record: &ZoteroRecord) -> AppResult<Organization> {
    let record = record.clone();
    state
        .organizations
        .update(|org| set_zotero_record(org, key, record, &Timestamp::now()))
        .await
}

struct Sent {
    record: ZoteroRecord,
    created: bool,
    performed: Vec<Kind>,
    target: SendTarget,
}

fn target_of(collection: Option<SelectedCollection>) -> SendTarget {
    match collection {
        Some(selected) => SendTarget::Collection {
            collection_key: non_empty(&selected.key),
            collection_name: non_empty(&selected.name),
        },
        None => SendTarget::Library,
    }
}

async fn send_steps(state: &Shared, origin: &str, key: &str) -> AppResult<Sent> {
    let indexed = state.require(key).await?;
    let filed = filing_of(
        &state.organizations.read().await?,
        key,
        &indexed.stored.provenance.captured_at,
    );
    let notes = filed.notes;
    state.zotero.require_ready().await?;
    let (mut record, created, target) = match filed.zotero {
        Some(record) => (record, false, SendTarget::EarlierSend),
        None => find_or_create(state, origin, &indexed).await?,
    };
    save(state, key, &record).await?;

    let mut performed = Vec::new();
    for step in pending_steps(&record, &indexed.extraction, &notes) {
        let done = perform(state, step, &mut record, &indexed).await?;
        record.steps.push(done);
        save(state, key, &record).await?;
        performed.push(step);
    }
    Ok(Sent {
        record,
        created,
        performed: kinds(&performed),
        target,
    })
}

fn performed_steps(kinds: &[Kind]) -> Vec<SendResponsePerformedItem> {
    kinds
        .iter()
        .map(|kind| match kind {
            Kind::Fields => SendResponsePerformedItem::Fields,
            Kind::Pdf => SendResponsePerformedItem::Pdf,
            Kind::Markdown => SendResponsePerformedItem::Markdown,
            Kind::Source => SendResponsePerformedItem::Source,
            Kind::Notes => SendResponsePerformedItem::Notes,
        })
        .collect()
}

async fn leave(state: &Shared, key: &str) -> AppResult<bool> {
    let kept = kept_offline(&state.organizations.read().await?, key);
    if !kept {
        remove(state, key).await?;
    }
    Ok(kept)
}

async fn send_item(state: Shared, origin: String, key: String) -> AppResult<SendResponse> {
    let _one_at_a_time = state.sends.async_lock(key.clone()).await;
    let indexed = state.require(&key).await?;
    let filed = filing_of(
        &state.organizations.read().await?,
        &key,
        &indexed.stored.provenance.captured_at,
    );
    if let Some(record) = &filed.zotero {
        if pending_steps(record, &indexed.extraction, &filed.notes).is_empty() {
            return Err(AppError::api(
                StatusCode::CONFLICT,
                ApiErrorErrorKind::AlreadySent,
                format!("{key} is already in Zotero as {}", *record.item_key),
            ));
        }
    }
    let sent = send_steps(&state, &origin, &key).await?;
    let kept = leave(&state, &key).await?;
    Ok(SendResponse {
        item_key: sent.record.item_key,
        created: sent.created,
        performed: performed_steps(&sent.performed),
        kept,
        target: sent.target,
    })
}

async fn send_and_extract_item(
    state: Shared,
    origin: String,
    key: String,
) -> AppResult<SendAndExtractResponse> {
    let _one_at_a_time = state.sends.async_lock(key.clone()).await;
    let indexed = state.require(&key).await?;
    let filed = filing_of(
        &state.organizations.read().await?,
        &key,
        &indexed.stored.provenance.captured_at,
    );
    if let Some(record) = &filed.zotero {
        if record.method == SendMethod::StandaloneAttachment {
            return Err(AppError::api(
                StatusCode::CONFLICT,
                ApiErrorErrorKind::AlreadySent,
                format!(
                    "{key} is already in Zotero as the standalone PDF {}",
                    *record.item_key
                ),
            ));
        }
    }
    let mut sent = send_steps(&state, &origin, &key).await?;
    let extractions = match indexed.extraction {
        Extraction::Extracted { .. } | Extraction::Unlabelled { .. } => Vec::new(),
        Extraction::None => extract_by_chain(&state, &key).await?,
    };
    if extractions
        .iter()
        .any(|outcome| matches!(outcome, ExtractionOutcome::Succeeded { .. }))
    {
        let markdown = send_steps(&state, &origin, &key).await?;
        sent.record = markdown.record;
        sent.performed.extend(markdown.performed);
    }
    let kept = leave(&state, &key).await?;
    Ok(SendAndExtractResponse {
        send: SendResponse {
            item_key: sent.record.item_key,
            created: sent.created,
            performed: performed_steps(&sent.performed),
            kept,
            target: sent.target,
        },
        extractions,
    })
}

async fn send_pdf_only_item(state: Shared, key: String) -> AppResult<SendResponse> {
    let _one_at_a_time = state.sends.async_lock(key.clone()).await;
    let indexed = state.require(&key).await?;
    let filed = filing_of(
        &state.organizations.read().await?,
        &key,
        &indexed.stored.provenance.captured_at,
    );
    if let Some(record) = &filed.zotero {
        if record.pending_collection_key.is_some() {
            return finish_standalone(&state, &key, record.clone(), false).await;
        }
        return Err(AppError::api(
            StatusCode::CONFLICT,
            ApiErrorErrorKind::AlreadySent,
            format!("{key} is already in Zotero as {}", *record.item_key),
        ));
    }
    let mut held = Vec::new();
    match filed.notes.len() {
        0 => {}
        1 => held.push("a note".to_string()),
        count => held.push(format!("{count} notes")),
    }
    if let Extraction::Extracted { .. } | Extraction::Unlabelled { .. } = indexed.extraction {
        held.push(
            if matches!(
                indexed.extraction,
                Extraction::Extracted {
                    source_kind: ExtractionExtractedSourceKind::ArxivLatex,
                    ..
                }
            ) {
                "an arXiv source archive"
            } else {
                "an extraction's Markdown"
            }
            .to_string(),
        );
    }
    if !held.is_empty() {
        return Err(AppError::api(
            StatusCode::CONFLICT,
            ApiErrorErrorKind::PdfOnlyRefused,
            format!(
                "{key} has {}, which a standalone PDF in Zotero cannot hold: send it to a Zotero item",
                held.join(" and ")
            ),
        ));
    }
    state.zotero.require_ready().await?;
    let bytes = tokio::fs::read(&indexed.path).await?;
    let attached = state
        .zotero
        .attach_standalone(&format!("{key}.pdf"), &indexed.stored.title.text, &bytes)
        .await?;
    let attachment = non_empty(&attached.attachment_key);
    let record = ZoteroRecord {
        item_key: attachment.clone(),
        pending_collection_key: attached.details.collection_key,
        pending_replacement: None,
        sent_at: Timestamp::now(),
        method: SendMethod::StandaloneAttachment,
        steps: vec![SendStep::Pdf {
            attachment_key: attachment.clone(),
        }],
    };
    save(&state, &key, &record).await?;
    finish_standalone(&state, &key, record, true).await
}

async fn finish_standalone(
    state: &Shared,
    key: &str,
    mut record: ZoteroRecord,
    created: bool,
) -> AppResult<SendResponse> {
    let target = match record.pending_collection_key.take() {
        Some(key) => {
            let name = state.zotero.collection_name(&key).await?;
            target_of(Some(SelectedCollection { key, name }))
        }
        None => target_of(None),
    };
    let kept = leave(state, key).await?;
    if kept {
        save(state, key, &record).await?;
    }
    Ok(SendResponse {
        item_key: record.item_key,
        created,
        performed: if created {
            vec![SendResponsePerformedItem::Pdf]
        } else {
            Vec::new()
        },
        kept,
        target,
    })
}

async fn send(
    State(state): State<Shared>,
    Path(key): Path<String>,
    headers: HeaderMap,
) -> AppResult<Json<SendResponse>> {
    let origin = origin(&headers)?;
    tokio::spawn(send_item(state, origin, key))
        .await
        .map_err(AppError::internal)?
        .map(Json)
}

async fn send_and_extract(
    State(state): State<Shared>,
    Path(key): Path<String>,
    headers: HeaderMap,
) -> AppResult<Json<SendAndExtractResponse>> {
    let origin = origin(&headers)?;
    tokio::spawn(send_and_extract_item(state, origin, key))
        .await
        .map_err(AppError::internal)?
        .map(Json)
}

async fn send_pdf_only(
    State(state): State<Shared>,
    Path(key): Path<String>,
) -> AppResult<Json<SendResponse>> {
    tokio::spawn(send_pdf_only_item(state, key))
        .await
        .map_err(AppError::internal)?
        .map(Json)
}

async fn delete(
    State(state): State<Shared>,
    Path(key): Path<String>,
) -> AppResult<Json<LibraryPayload>> {
    let _one_at_a_time = state.sends.async_lock(key.clone()).await;
    state.require(&key).await?;
    let organization = remove(&state, &key).await?;
    Ok(Json(state.payload_of(organization).await?))
}

pub fn routes() -> Router<Shared> {
    Router::new()
        .route("/api/items/{key}/zotero", post(send))
        .route("/api/items/{key}/zotero/extracted", post(send_and_extract))
        .route("/api/items/{key}/zotero/pdf-only", post(send_pdf_only))
        .route("/api/items/{key}", axum::routing::delete(delete))
}
