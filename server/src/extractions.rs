use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use axum::extract::{Path as UrlPath, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use walkdir::WalkDir;

use crate::config::{EXTRACTION_ARTIFACTS, EXTRACTION_MARKDOWN, EXTRACTION_METADATA};
use crate::contract::{
    ApiErrorErrorKind, ExtractionManifest, ExtractionManifestPluginsItem, ExtractionOutcome,
    ExtractionOutcomeRejectedViolationsItem, ExtractionOutcomeRejectedViolationsItemObserved,
    ExtractionOutcomeSucceededArtifactsItem, ExtractionOutcomeSucceededMarkdown,
    ExtractionPluginsResponse, ExtractionPluginsResponsePluginsItem, ExtractionSource,
    ExtractionSourceKind, NonEmpty, PdfLimit,
};
use crate::error::{AppError, AppResult};
use crate::index::IndexedItem;
use crate::layout::{self, Key};
use crate::publication::EXTRACTION_OUTPUT;
use crate::python::{exit_code, within};
use crate::sources::sha256;
use crate::state::Shared;

async fn manifest(state: &Shared) -> AppResult<ExtractionManifest> {
    let path = &state.config.extractions_manifest;
    let text = tokio::fs::read_to_string(path).await?;
    let manifest: ExtractionManifest = serde_json::from_str(&text).map_err(|error| {
        AppError::internal(format!("{} fails its schema: {error}", path.display()))
    })?;
    if let Some(plugin) = manifest.plugins.iter().find(|plugin| {
        plugin.command.join(" ").split_whitespace().any(|word| {
            matches!(
                word.to_ascii_lowercase().as_str(),
                "pdftotext" | "pymupdf" | "fitz"
            )
        })
    }) {
        return Err(AppError::internal(format!(
            "plugin {} is a generic PDF text command, not a structured extraction provider",
            *plugin.id
        )));
    }
    Ok(manifest)
}

async fn plugins(State(state): State<Shared>) -> AppResult<Json<ExtractionPluginsResponse>> {
    Ok(Json(ExtractionPluginsResponse {
        plugins: manifest(&state)
            .await?
            .plugins
            .into_iter()
            .map(|plugin| ExtractionPluginsResponsePluginsItem {
                id: plugin.id,
                name: plugin.name,
                source_kind: plugin.source_kind,
                authoritative: plugin.authoritative,
                accepted_inputs: plugin.accepted_inputs,
            })
            .collect(),
    }))
}

fn nonempty(text: String) -> NonEmpty {
    text.try_into().expect("the text is never empty")
}

fn source_matches_url(source: &ExtractionSource, pdf_url: &str) -> bool {
    let Ok(url) = url::Url::parse(pdf_url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    match source {
        ExtractionSource::Arxiv => {
            (host == "arxiv.org" || host.ends_with(".arxiv.org"))
                && regex::Regex::new(
                    r"(?i)^/(?:pdf|abs|e-print)/(?:(?:[a-z-]+(?:\.[a-z]{2})?/\d{7})|(?:\d{4}\.\d{4,5}))(?:v\d+)?/?$",
                )
                .expect("the arXiv URL pattern is valid")
                .is_match(url.path())
        }
    }
}

fn violations(
    plugin: &ExtractionManifestPluginsItem,
    indexed: &IndexedItem,
) -> Vec<ExtractionOutcomeRejectedViolationsItem> {
    let failures: Vec<Vec<_>> = plugin
        .accepted_inputs
        .iter()
        .flat_map(|input| {
            let failed: Vec<_> = input
                .limits
                .iter()
                .filter_map(|limit| {
                    let observed = match limit {
                        PdfLimit::MaxPages(pages) => (indexed.pages > pages.get()).then(|| {
                            ExtractionOutcomeRejectedViolationsItemObserved::Integer(
                                i64::try_from(indexed.pages).expect("a page count fits i64"),
                            )
                        }),
                        PdfLimit::MaxBytes(bytes) => {
                            (indexed.size_bytes > bytes.get()).then(|| {
                                ExtractionOutcomeRejectedViolationsItemObserved::Integer(
                                    i64::try_from(indexed.size_bytes)
                                        .expect("a byte count fits i64"),
                                )
                            })
                        }
                        PdfLimit::Source(source) => {
                            (!source_matches_url(source, &indexed.stored.provenance.pdf_url)).then(
                                || {
                                    ExtractionOutcomeRejectedViolationsItemObserved::String(
                                        indexed.stored.provenance.pdf_url.clone(),
                                    )
                                },
                            )
                        }
                    };
                    observed.map(|observed| ExtractionOutcomeRejectedViolationsItem {
                        limit: limit.clone(),
                        observed,
                    })
                })
                .collect();
            std::iter::once(failed)
        })
        .collect();
    if failures.iter().any(Vec::is_empty) {
        Vec::new()
    } else {
        failures.into_iter().flatten().collect()
    }
}

fn arguments(plugin: &ExtractionManifestPluginsItem, pdf: &Path, output: &Path) -> Vec<String> {
    plugin
        .command
        .iter()
        .map(|argument| {
            argument
                .replace("$output", &output.to_string_lossy())
                .replace("$pdf", &pdf.to_string_lossy())
        })
        .collect()
}

fn broken(message: String) -> AppError {
    AppError::api(
        StatusCode::BAD_GATEWAY,
        ApiErrorErrorKind::PluginContractBroken,
        message,
    )
}

fn produced(plugin_id: &str, output: &Path, native: bool) -> AppResult<bool> {
    let mut names = Vec::new();
    for entry in std::fs::read_dir(output)? {
        names.push(entry?.file_name().to_string_lossy().into_owned());
    }
    names.sort();
    let kept = names
        .iter()
        .all(|name| name == EXTRACTION_MARKDOWN || name == EXTRACTION_ARTIFACTS)
        && (native || names.iter().any(|name| name == EXTRACTION_MARKDOWN));
    if !kept {
        return Err(broken(format!(
            "plugin {plugin_id} wrote {names:?}, not {EXTRACTION_MARKDOWN} and {EXTRACTION_ARTIFACTS}/"
        )));
    }
    if !native
        && std::fs::read_to_string(output.join(EXTRACTION_MARKDOWN))?
            .trim()
            .is_empty()
    {
        return Err(broken(format!(
            "plugin {plugin_id} wrote an empty {EXTRACTION_MARKDOWN}"
        )));
    }
    Ok(names.iter().any(|name| name == EXTRACTION_ARTIFACTS))
}

fn artifact(path: &Path, relative: &Path) -> AppResult<(NonEmpty, crate::contract::Sha256, i64)> {
    if !path.symlink_metadata()?.is_file() {
        return Err(broken(format!(
            "expected a regular file at {}",
            path.display()
        )));
    }
    let bytes = std::fs::read(path)?;
    Ok((
        nonempty(relative.to_string_lossy().into_owned()),
        sha256(&bytes)
            .try_into()
            .expect("a SHA-256 digest is 64 hex digits"),
        i64::try_from(bytes.len()).map_err(AppError::internal)?,
    ))
}

fn staged_result(
    output: &Path,
    key: &str,
    plugin: &ExtractionManifestPluginsItem,
) -> AppResult<ExtractionOutcome> {
    let parsed = Key::parse(key).expect("an indexed key is a key");
    let root = Path::new("");
    let document = layout::document_dir(root, &parsed);
    let public_markdown = layout::markdown_path(root, &parsed);
    let markdown = output
        .join(EXTRACTION_MARKDOWN)
        .is_file()
        .then(|| {
            artifact(
                &output.join(EXTRACTION_MARKDOWN),
                public_markdown
                    .strip_prefix(&document)
                    .expect("Markdown belongs to the paper"),
            )
        })
        .transpose()?
        .map(|(path, sha256, size)| ExtractionOutcomeSucceededMarkdown { path, sha256, size });
    let mut artifacts = Vec::new();
    let public_artifacts = layout::extraction_dir(root, &parsed);
    let public_artifacts = public_artifacts
        .strip_prefix(&document)
        .expect("artifacts belong to the paper");
    let directory = output.join(EXTRACTION_ARTIFACTS);
    if directory.is_dir() {
        for entry in WalkDir::new(&directory).sort_by_file_name() {
            let entry = entry.map_err(AppError::internal)?;
            if !entry.file_type().is_dir()
                && entry.file_name().to_string_lossy() != EXTRACTION_METADATA
            {
                let relative = entry
                    .path()
                    .strip_prefix(&directory)
                    .expect("walked staged artifact");
                let (path, sha256, size) =
                    artifact(entry.path(), &public_artifacts.join(relative))?;
                artifacts.push(ExtractionOutcomeSucceededArtifactsItem { path, sha256, size });
            }
        }
    }
    Ok(ExtractionOutcome::Succeeded {
        key: nonempty(key.to_string()),
        plugin_id: plugin.id.clone(),
        source_kind: plugin.source_kind,
        authoritative: plugin.authoritative,
        markdown,
        artifacts,
    })
}

async fn run(
    state: &Shared,
    plugin: &ExtractionManifestPluginsItem,
    indexed: &IndexedItem,
) -> AppResult<ExtractionOutcome> {
    let key = indexed.stored.key.to_string();
    let staging = tempfile::Builder::new()
        .prefix(".extracting-")
        .tempdir_in(&state.config.root)?;
    let output = staging.path().join(EXTRACTION_OUTPUT);
    std::fs::create_dir(&output)?;
    let arguments = arguments(plugin, &indexed.path, &output);
    let (program, rest) = arguments
        .split_first()
        .expect("the manifest schema requires a command");
    let child = state
        .store
        .python()
        .command(program)
        .args(rest)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            AppError::internal(format!("plugin {} did not start: {error}", *plugin.id))
        })?;
    let seconds = state.config.app.plugins.extraction_timeout_seconds;
    let limit = Duration::from_secs(seconds.get());
    let group = child.id();
    let Some(finished) = within(group, limit, child.wait_with_output()).await? else {
        return Ok(ExtractionOutcome::TimedOut {
            key: nonempty(key),
            plugin_id: plugin.id.clone(),
            seconds,
        });
    };
    let finished = finished?;
    if !finished.status.success() {
        return Ok(ExtractionOutcome::Failed {
            key: nonempty(key),
            plugin_id: plugin.id.clone(),
            exit_code: exit_code(finished.status),
            stderr: String::from_utf8_lossy(&finished.stderr).into_owned(),
        });
    }
    let native = matches!(plugin.source_kind, ExtractionSourceKind::ArxivLatex);
    let with_artifacts = produced(&plugin.id, &output, native)?;
    if !plugin.authoritative {
        return Err(broken(format!(
            "plugin {} is not marked authoritative",
            *plugin.id
        )));
    }
    let artifacts = output.join(EXTRACTION_ARTIFACTS);
    if native {
        let archive = artifacts.join("source.eprint");
        if !archive.is_file() || std::fs::metadata(&archive)?.len() == 0 {
            return Err(broken(format!(
                "plugin {} did not produce required source artifact source.eprint",
                *plugin.id
            )));
        }
    }
    if !with_artifacts {
        std::fs::create_dir(&artifacts)?;
    }
    std::fs::write(
        artifacts.join(EXTRACTION_METADATA),
        serde_json::json!({
            "sourceKind": plugin.source_kind,
            "authoritative": plugin.authoritative,
        })
        .to_string(),
    )?;
    let outcome = staged_result(&output, &key, plugin)?;
    state
        .store
        .place_extraction(
            &key,
            &indexed.stored.provenance,
            staging,
            &output.join(EXTRACTION_MARKDOWN),
            &artifacts,
        )
        .await?;
    state.stored();
    Ok(outcome)
}

fn log_shortfall(outcome: &ExtractionOutcome) {
    let (key, plugin_id, reason) = match outcome {
        ExtractionOutcome::Succeeded { .. } => return,
        ExtractionOutcome::Failed {
            key,
            plugin_id,
            exit_code,
            stderr,
        } => (key, plugin_id, format!("exit code {exit_code}: {stderr:?}")),
        ExtractionOutcome::TimedOut {
            key,
            plugin_id,
            seconds,
        } => (key, plugin_id, format!("timed out after {seconds} seconds")),
        ExtractionOutcome::Rejected {
            key,
            plugin_id,
            violations,
        } => (
            key,
            plugin_id,
            format!("rejected: {}", serde_json::json!(violations)),
        ),
    };
    eprintln!(
        "pdf-bucket: extraction of {} by {}: {reason}",
        key.as_str(),
        plugin_id.as_str()
    );
}

async fn extract_with(state: &Shared, key: &str, plugin_id: &str) -> AppResult<ExtractionOutcome> {
    let indexed = state.require(key).await?;
    let mut activity = state.events.extracting(&indexed.stored);
    let outcome = attempt(state, &indexed, plugin_id).await?;
    activity.finish(&outcome);
    log_shortfall(&outcome);
    Ok(outcome)
}

async fn attempt(
    state: &Shared,
    indexed: &IndexedItem,
    plugin_id: &str,
) -> AppResult<ExtractionOutcome> {
    let manifest = manifest(state).await?;
    let Some(plugin) = manifest
        .plugins
        .iter()
        .find(|plugin| *plugin.id == plugin_id)
    else {
        return Err(AppError::api(
            StatusCode::NOT_FOUND,
            ApiErrorErrorKind::UnknownPlugin,
            format!("no extraction plugin has id {plugin_id}"),
        ));
    };
    let violations = violations(plugin, indexed);
    if !violations.is_empty() {
        return Ok(ExtractionOutcome::Rejected {
            key: indexed.stored.key.clone(),
            plugin_id: plugin.id.clone(),
            violations,
        });
    }
    run(state, plugin, indexed).await
}

pub async fn extract_by_chain(state: &Shared, key: &str) -> AppResult<Vec<ExtractionOutcome>> {
    let _guard = state.extractions.async_lock(key.to_string()).await;
    let mut outcomes = Vec::new();
    let manifest = manifest(state).await?;
    let source = manifest
        .plugins
        .iter()
        .filter(|plugin| matches!(plugin.source_kind, ExtractionSourceKind::ArxivLatex))
        .map(|plugin| plugin.id.as_str());
    let configured = state
        .config
        .app
        .plugins
        .send_extraction_chain
        .iter()
        .map(|id| id.as_str())
        .filter(|id| {
            !manifest.plugins.iter().any(|plugin| {
                plugin.id.as_str() == *id
                    && matches!(plugin.source_kind, ExtractionSourceKind::ArxivLatex)
            })
        });
    for plugin_id in source.chain(configured) {
        let outcome = extract_with(state, key, plugin_id).await?;
        let extracted = matches!(&outcome, ExtractionOutcome::Succeeded { .. });
        let source_error = manifest.plugins.iter().any(|plugin| {
            plugin.id.as_str() == plugin_id
                && matches!(plugin.source_kind, ExtractionSourceKind::ArxivLatex)
        }) && !matches!(
            &outcome,
            ExtractionOutcome::Succeeded { .. }
                | ExtractionOutcome::Rejected { .. }
                | ExtractionOutcome::Failed { exit_code: 2, .. }
        );
        outcomes.push(outcome);
        if extracted || source_error {
            break;
        }
    }
    Ok(outcomes)
}

fn already_running() -> AppError {
    AppError::api(
        StatusCode::CONFLICT,
        ApiErrorErrorKind::InvalidRequest,
        "Extraction is already running",
    )
}

async fn retry_enrichment(
    State(state): State<Shared>,
    UrlPath(key): UrlPath<String>,
) -> AppResult<StatusCode> {
    let _guard = state
        .extractions
        .try_lock(key.clone())
        .ok_or_else(already_running)?;
    let indexed = state.require(&key).await?;
    enrich_and_record(&state, &indexed.stored).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn extract(
    State(state): State<Shared>,
    UrlPath((key, plugin_id)): UrlPath<(String, String)>,
) -> AppResult<(StatusCode, Json<ExtractionOutcome>)> {
    let _guard = state
        .extractions
        .try_lock(key.clone())
        .ok_or_else(already_running)?;
    let outcome = extract_with(&state, &key, &plugin_id).await?;
    let status = match outcome {
        ExtractionOutcome::Succeeded { .. } => StatusCode::OK,
        ExtractionOutcome::Failed { .. } => StatusCode::BAD_GATEWAY,
        ExtractionOutcome::Rejected { .. } => StatusCode::UNPROCESSABLE_ENTITY,
        ExtractionOutcome::TimedOut { .. } => StatusCode::GATEWAY_TIMEOUT,
    };
    Ok((status, Json(outcome)))
}

async fn enrich(state: &Shared, item: &crate::contract::StoredItem) -> AppResult<()> {
    let indexed = state.require(&item.key).await?;
    if indexed.stored.provenance != item.provenance {
        return Ok(());
    }
    let manifest = manifest(state).await?;
    let source = manifest
        .plugins
        .iter()
        .filter(|plugin| matches!(plugin.source_kind, ExtractionSourceKind::ArxivLatex));
    let configured = state
        .config
        .app
        .plugins
        .send_extraction_chain
        .iter()
        .filter_map(|id| {
            manifest.plugins.iter().find(|plugin| {
                plugin.id.as_str() == id.as_str()
                    && !matches!(plugin.source_kind, ExtractionSourceKind::ArxivLatex)
            })
        });
    let mut failures = Vec::new();
    for plugin in source.chain(configured) {
        if !violations(plugin, &indexed).is_empty() {
            continue;
        }
        let outcome = run(state, plugin, &indexed).await;
        let source_error = matches!(plugin.source_kind, ExtractionSourceKind::ArxivLatex)
            && !matches!(&outcome, Ok(ExtractionOutcome::Failed { exit_code: 2, .. }));
        let reason = match outcome {
            Ok(ExtractionOutcome::Succeeded { .. }) => {
                for failure in &failures {
                    eprintln!(
                        "pdf-bucket: extraction of {}: {failure:?}",
                        item.key.as_str()
                    );
                }
                return Ok(());
            }
            Ok(ExtractionOutcome::Failed {
                exit_code, stderr, ..
            }) => format!("exit {exit_code}: {stderr}"),
            Ok(ExtractionOutcome::TimedOut { seconds, .. }) => {
                format!("timed out after {seconds} seconds")
            }
            Ok(ExtractionOutcome::Rejected { .. }) => "input rejected".to_string(),
            Err(error) => error.to_string(),
        };
        failures.push(format!("{}: {reason}", plugin.name.as_str()));
        if source_error {
            break;
        }
    }
    Err(AppError::internal(if failures.is_empty() {
        "No configured extraction provider accepts this paper.".to_string()
    } else {
        failures.join("\n")
    }))
}

async fn enrich_and_record(state: &Shared, item: &crate::contract::StoredItem) {
    let indexed = match state.require(&item.key).await {
        Ok(indexed) => indexed,
        Err(error) => {
            eprintln!(
                "Could not inspect {} for enrichment: {error}",
                item.key.as_str()
            );
            return;
        }
    };
    if indexed.stored.provenance != item.provenance
        || matches!(
            indexed.extraction,
            crate::contract::Extraction::Extracted { .. }
        )
    {
        return;
    }
    let _activity = state.events.extracting(item);
    if let Err(error) = enrich(state, item).await {
        eprintln!(
            "pdf-bucket: extraction of {}: {:?}",
            item.key.as_str(),
            error.message()
        );
        if let Err(write_error) = state
            .store
            .record_enrichment_failure(item, error.message())
            .await
        {
            eprintln!(
                "Could not record enrichment failure for {}: {write_error}",
                item.key.as_str()
            );
        }
        state.stored();
    }
}

pub fn start_enrichment(state: &Shared, item: &crate::contract::StoredItem) {
    let state = state.clone();
    let item = item.clone();
    tokio::spawn(async move {
        let _guard = state.extractions.async_lock(item.key.to_string()).await;
        enrich_and_record(&state, &item).await;
    });
}

pub fn routes() -> Router<Shared> {
    Router::new()
        .route("/api/plugins/extractions", get(plugins))
        .route("/api/items/{key}/enrichment", post(retry_enrichment))
        .route("/api/items/{key}/extractions/{plugin_id}", post(extract))
}
