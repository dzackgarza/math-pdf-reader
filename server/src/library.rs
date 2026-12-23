use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use rusqlite::Connection;

use crate::app::origin;
use crate::contract::{
    Activity, ApiErrorErrorKind, BucketItem, BulkCollectionsRequest, BulkTagsRequest, Collection,
    CollectionUpdateRequest, ItemNote, LibraryPayload, ManualMetadataRequest, NewCollectionRequest,
    NewSavedSearchRequest, NewSavedSearchRequestMatch, NonEmpty, NoteRequest,
    PreferencesUpdateRequest, Reading, ReadingRequest, RetrieveMetadataResponse, Rule, SavedSearch,
    SavedSearchMatch, SavedSearchUpdateRequest, SavedSearchUpdateRequestMatch, Settings, Timestamp,
    TitleSource,
};
use crate::database::records_file;
use crate::error::{AppError, AppResult};
use crate::export::forget_missing;
use crate::organization::{
    add_collection, add_note, add_saved_search, collection_exists, collections,
    collections_holding, delete_collection, delete_note, delete_saved_search, file_many,
    holds_member, log_activity, non_empty, preferences as stored_preferences, replace_saved_search,
    set_preferences, set_reading, tags_of, update_collection, FilingDelta, Membership,
};
use crate::sources::sha256;
use crate::state::{parse_body, Shared};
use crate::store::{Replacement, ResolvedMetadata};
use crate::titles::retrieve_metadata;

type Payload = AppResult<Json<LibraryPayload>>;

fn unknown_collection(ids: &[String]) -> AppError {
    AppError::api(
        StatusCode::BAD_REQUEST,
        ApiErrorErrorKind::UnknownCollection,
        format!("no collection has id {}", ids.join(", ")),
    )
}

fn known_collections<'a>(
    connection: &Connection,
    ids: impl IntoIterator<Item = &'a str>,
) -> AppResult<()> {
    let mut unknown = Vec::new();
    for id in ids {
        if !collection_exists(connection, id)? {
            unknown.push(id.to_string());
        }
    }
    if unknown.is_empty() {
        Ok(())
    } else {
        Err(unknown_collection(&unknown))
    }
}

fn filed_into(
    connection: &Connection,
    items: &[NonEmpty],
    collections: &[NonEmpty],
    at: &Timestamp,
) -> AppResult<Vec<Activity>> {
    let mut entries = Vec::new();
    for collection_id in collections {
        let mut count = 0;
        for item in items {
            if !holds_member(connection, Membership::Collection, item, collection_id)? {
                count += 1;
            }
        }
        if let Some(count) = std::num::NonZeroU64::new(count) {
            entries.push(Activity::Filed {
                at: at.clone(),
                collection_id: collection_id.clone(),
                count,
            });
        }
    }
    Ok(entries)
}

fn tagged_in(
    connection: &Connection,
    items: &[NonEmpty],
    tags: &[NonEmpty],
    at: &Timestamp,
) -> AppResult<Vec<Activity>> {
    let mut added = Vec::new();
    for tag in tags {
        for item in items {
            if !holds_member(connection, Membership::Tag, item, tag)? {
                added.push(tag.clone());
                break;
            }
        }
    }
    if added.is_empty() {
        return Ok(Vec::new());
    }
    Ok(collections_holding(connection, items)?
        .into_iter()
        .map(|(collection_id, count)| Activity::Tagged {
            at: at.clone(),
            collection_id,
            count: std::num::NonZeroU64::new(count).expect("a holding collection holds an item"),
            tags: added.clone(),
        })
        .collect())
}

async fn library(State(state): State<Shared>) -> Payload {
    Ok(Json(state.payload().await?))
}

async fn preferences(State(state): State<Shared>, body: Bytes) -> Payload {
    let update: PreferencesUpdateRequest = parse_body(&body)?;
    state
        .change(|transaction| {
            let mut preferences = stored_preferences(transaction)?;
            if let Some(outline_on_open) = update.outline_on_open {
                preferences.outline_on_open = outline_on_open;
            }
            if let Some(theme) = update.theme {
                preferences.theme = theme;
            }
            if let Some(reader_night_mode) = update.reader_night_mode {
                preferences.reader_night_mode = reader_night_mode;
            }
            set_preferences(transaction, &preferences)
        })
        .await
}

async fn settings(State(state): State<Shared>) -> Json<Settings> {
    let text = |path: &std::path::Path| {
        path.to_string_lossy()
            .into_owned()
            .try_into()
            .expect("a path is not empty")
    };
    Json(Settings {
        root: text(&state.config.root),
        records_file: text(&records_file(&state.config.root)),
    })
}

async fn metadata(
    State(state): State<Shared>,
    headers: HeaderMap,
    Path(key): Path<String>,
) -> AppResult<Json<RetrieveMetadataResponse>> {
    state.require(&key).await?;
    let outcome = retrieve_metadata(&state, &origin(&headers)?, &key).await;
    let indexed = state.indexed(&key).await?.ok_or_else(|| {
        AppError::internal(format!(
            "{key} left the store while its metadata was retrieved"
        ))
    })?;
    let item = state.item(&indexed)?;
    Ok(Json(RetrieveMetadataResponse { outcome, item }))
}

async fn edit_metadata(
    State(state): State<Shared>,
    Path(key): Path<String>,
    body: Bytes,
) -> AppResult<Json<BucketItem>> {
    let request: ManualMetadataRequest = parse_body(&body)?;
    let provenance = state.require(&key).await?.stored.provenance;
    let metadata = ResolvedMetadata {
        title: String::from(request.title),
        authors: request.authors.into_iter().map(String::from).collect(),
        year: request.year,
        abstract_: request.abstract_.map(String::from),
    };
    state
        .store
        .record_metadata(&key, &provenance, TitleSource::Manual, &metadata)
        .await?;
    state.stored();
    let indexed = state.indexed(&key).await?.ok_or_else(|| {
        AppError::internal(format!(
            "{key} left the store after its metadata was edited"
        ))
    })?;
    Ok(Json(state.item(&indexed)?))
}

fn if_match(headers: &HeaderMap) -> AppResult<String> {
    let Some(value) = headers.get(header::IF_MATCH) else {
        return Err(AppError::api(
            StatusCode::PRECONDITION_REQUIRED,
            ApiErrorErrorKind::InvalidRequest,
            "a save names the stored PDF it was made from in If-Match",
        ));
    };
    let tag = value
        .to_str()
        .map_err(|error| AppError::invalid(format!("If-Match is not text: {error}")))?;
    match tag
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
    {
        Some(sha256)
            if sha256.len() == 64 && sha256.bytes().all(|byte| byte.is_ascii_hexdigit()) =>
        {
            Ok(sha256.to_ascii_lowercase())
        }
        _ => Err(AppError::invalid(format!(
            "If-Match {tag} is not one quoted SHA-256 entity tag"
        ))),
    }
}

pub fn entity_tag(sha256: &str) -> HeaderValue {
    HeaderValue::from_str(&format!("\"{sha256}\"")).expect("a hex digest is a header value")
}

async fn replace_pdf(
    State(state): State<Shared>,
    Path(key): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Response> {
    let base = if_match(&headers)?;
    let saved = sha256(&body);
    match state.store.replace(&key, body.to_vec(), &base).await? {
        Replacement::Stale { stored_sha256 } => {
            let mut refused = AppError::api(
                StatusCode::PRECONDITION_FAILED,
                ApiErrorErrorKind::StalePdf,
                format!("{key} changed after this reader loaded it (another window saved it)"),
            )
            .into_response();
            refused
                .headers_mut()
                .insert(header::ETAG, entity_tag(&stored_sha256));
            Ok(refused)
        }
        Replacement::ProvenanceMismatch => Err(AppError::api(
            StatusCode::CONFLICT,
            ApiErrorErrorKind::ProvenanceMismatch,
            format!("the PDF does not carry the provenance embedded in {key}"),
        )),
        Replacement::Replaced => {
            let indexed = state.indexed(&key).await?.ok_or_else(|| {
                AppError::internal(format!("{key} left the store while its PDF was replaced"))
            })?;
            let item = state.item(&indexed)?;
            Ok(([(header::ETAG, entity_tag(&saved))], Json(item)).into_response())
        }
    }
}

async fn reading(
    State(state): State<Shared>,
    headers: HeaderMap,
    Path(key): Path<String>,
    body: Bytes,
) -> Payload {
    let request: ReadingRequest = parse_body(&body)?;
    if request.page > request.pages {
        return Err(AppError::invalid("page lies beyond the page count"));
    }
    let publishing = state.records.publishing().await?;
    let indexed = state.require(&key).await?;
    if request.edition != indexed.stored.provenance {
        return Err(AppError::api(
            StatusCode::CONFLICT,
            ApiErrorErrorKind::StalePdf,
            format!("{key} changed after this reader displayed it"),
        ));
    }
    let reading = Reading::Viewed {
        page: request.page,
        pages: request.pages,
        zoom: Some(request.zoom),
        viewed_at: Timestamp::now(),
    };
    let captured_at = indexed.stored.provenance.captured_at;
    let payload = state
        .change_items(&[&key], |transaction| {
            set_reading(transaction, &key, &captured_at, &reading)
        })
        .await?;
    drop(publishing);
    if let Err(failure) =
        crate::ai::announce_view(&state, &key, &request.edition, &origin(&headers)?).await
    {
        eprintln!("pdf-bucket: the assistant was not told the reader's page: {failure:?}");
    }
    Ok(payload)
}

async fn add_item_note(
    State(state): State<Shared>,
    Path(key): Path<String>,
    body: Bytes,
) -> Payload {
    let request: NoteRequest = parse_body(&body)?;
    let at = Timestamp::now();
    let note = ItemNote {
        id: non_empty(&uuid::Uuid::new_v4().to_string()),
        note: request.note,
        date_added: at.clone(),
        date_modified: at,
    };
    state
        .change_items(&[&key], |transaction| add_note(transaction, &key, &note))
        .await
}

async fn delete_item_note(
    State(state): State<Shared>,
    Path((key, note_id)): Path<(String, String)>,
) -> Payload {
    state
        .change_items(&[&key], |transaction| {
            delete_note(transaction, &key, &note_id, &Timestamp::now())
        })
        .await
}

fn key_strs(keys: &[NonEmpty]) -> Vec<&str> {
    keys.iter().map(|key| key.as_str()).collect()
}

async fn bulk_tags(State(state): State<Shared>, body: Bytes) -> Payload {
    let request: BulkTagsRequest = parse_body(&body)?;
    let (add, remove) = (tags_of(&request.add), tags_of(&request.remove));
    state
        .change_items(&key_strs(&request.keys), |transaction| {
            let at = Timestamp::now();
            let activity = tagged_in(transaction, &request.keys, &add, &at)?;
            let change = FilingDelta {
                add_tags: &add,
                remove_tags: &remove,
                add_collections: &[],
                remove_collections: &[],
            };
            file_many(transaction, &request.keys, &change, &at)?;
            log_activity(transaction, &activity)
        })
        .await
}

async fn bulk_collections(State(state): State<Shared>, body: Bytes) -> Payload {
    let request: BulkCollectionsRequest = parse_body(&body)?;
    state
        .change_items(&key_strs(&request.keys), |transaction| {
            known_collections(
                transaction,
                request
                    .add
                    .iter()
                    .chain(&request.remove)
                    .map(|id| id.as_str()),
            )?;
            let at = Timestamp::now();
            let activity = filed_into(transaction, &request.keys, &request.add, &at)?;
            let change = FilingDelta {
                add_tags: &[],
                remove_tags: &[],
                add_collections: &request.add,
                remove_collections: &request.remove,
            };
            file_many(transaction, &request.keys, &change, &at)?;
            log_activity(transaction, &activity)
        })
        .await
}

async fn new_collection(State(state): State<Shared>, body: Bytes) -> AppResult<Json<Collection>> {
    let request: NewCollectionRequest = parse_body(&body)?;
    let collection = Collection {
        id: non_empty(&uuid::Uuid::new_v4().to_string()),
        name: request.name,
        parent_id: request.parent_id,
        description: String::new(),
        pinned: false,
        keep_offline: false,
    };
    let created = Activity::Created {
        at: Timestamp::now(),
        collection_id: collection.id.clone(),
    };
    state.records.write(|transaction| {
        known_collections(
            transaction,
            collection.parent_id.as_ref().map(|id| id.as_str()),
        )?;
        add_collection(transaction, &collection)?;
        log_activity(transaction, &[created])
    })?;
    Ok(Json(collection))
}

async fn edit_collection(
    State(state): State<Shared>,
    Path(id): Path<String>,
    body: Bytes,
) -> Payload {
    let update: CollectionUpdateRequest = parse_body(&body)?;
    state
        .change(|transaction| {
            let before = collections(transaction)?
                .into_iter()
                .find(|collection| *collection.id == id);
            let switched = match (update.keep_offline, before) {
                (Some(on), Some(before)) if on != before.keep_offline => {
                    vec![Activity::KeptOffline {
                        at: Timestamp::now(),
                        collection_id: non_empty(&id),
                        on,
                    }]
                }
                _ => Vec::new(),
            };
            update_collection(transaction, &id, &update)?;
            log_activity(transaction, &switched)
        })
        .await
}

async fn remove_collection(State(state): State<Shared>, Path(id): Path<String>) -> Payload {
    state
        .change(|transaction| delete_collection(transaction, &id, &Timestamp::now()))
        .await
}

fn known_rule_collections(connection: &Connection, rules: &[Rule]) -> AppResult<()> {
    known_collections(
        connection,
        rules.iter().filter_map(|rule| match rule {
            Rule::Collection { value, .. } => Some(value.as_str()),
            _ => None,
        }),
    )
}

async fn new_saved_search(
    State(state): State<Shared>,
    body: Bytes,
) -> AppResult<Json<SavedSearch>> {
    let request: NewSavedSearchRequest = parse_body(&body)?;
    let search = SavedSearch {
        id: non_empty(&uuid::Uuid::new_v4().to_string()),
        name: request.name,
        match_: match request.match_ {
            NewSavedSearchRequestMatch::All => SavedSearchMatch::All,
            NewSavedSearchRequestMatch::Any => SavedSearchMatch::Any,
        },
        rules: request.rules,
    };
    state.records.write(|transaction| {
        known_rule_collections(transaction, &search.rules)?;
        add_saved_search(transaction, &search)
    })?;
    Ok(Json(search))
}

async fn edit_saved_search(
    State(state): State<Shared>,
    Path(id): Path<String>,
    body: Bytes,
) -> Payload {
    let request: SavedSearchUpdateRequest = parse_body(&body)?;
    let search = SavedSearch {
        id: non_empty(&id),
        name: request.name,
        match_: match request.match_ {
            SavedSearchUpdateRequestMatch::All => SavedSearchMatch::All,
            SavedSearchUpdateRequestMatch::Any => SavedSearchMatch::Any,
        },
        rules: request.rules,
    };
    state
        .change(|transaction| {
            known_rule_collections(transaction, &search.rules)?;
            replace_saved_search(transaction, &search)
        })
        .await
}

async fn remove_saved_search(State(state): State<Shared>, Path(id): Path<String>) -> Payload {
    state
        .change(|transaction| delete_saved_search(transaction, &id))
        .await
}

async fn forget(State(state): State<Shared>, Path(key): Path<String>) -> Payload {
    forget_missing(&state.store, state.exporter.export_file(), &key).await?;
    Ok(Json(state.payload().await?))
}

pub fn routes() -> Router<Shared> {
    Router::new()
        .route("/api/library", get(library))
        .route("/api/preferences", patch(preferences))
        .route("/api/settings", get(settings))
        .route("/api/app-build", get(crate::app_build::app_build))
        .route(
            "/api/items/{key}/metadata",
            post(metadata).patch(edit_metadata),
        )
        .route("/api/items/{key}/pdf", put(replace_pdf))
        .route("/api/items/{key}/reading", put(reading))
        .route("/api/items/{key}/notes", post(add_item_note))
        .route("/api/items/{key}/notes/{note_id}", delete(delete_item_note))
        .route("/api/missing/{key}", delete(forget))
        .route("/api/bulk/tags", post(bulk_tags))
        .route("/api/bulk/collections", post(bulk_collections))
        .route("/api/collections", post(new_collection))
        .route(
            "/api/collections/{id}",
            patch(edit_collection).delete(remove_collection),
        )
        .route("/api/saved-searches", post(new_saved_search))
        .route(
            "/api/saved-searches/{id}",
            put(edit_saved_search).delete(remove_saved_search),
        )
}
