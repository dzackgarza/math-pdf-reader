pub mod ai;
pub mod app;
pub mod app_build;
pub mod arxiv;
mod catalog;
pub mod config;
pub mod contract;
pub mod database;
pub mod error;
pub mod events;
pub mod export;
pub mod extensions;
mod extraction_publication;
pub mod extractions;
pub mod guard;
pub mod guesses;
pub mod imports;
pub mod index;
pub mod layout;
pub mod legacy;
pub mod library;
pub mod organization;
mod publication;
pub mod python;
pub mod reader;
pub mod send;
pub mod sessions;
pub mod source_routes;
pub mod sources;
pub mod state;
pub mod store;
pub mod thumbnails;
pub mod titles;
pub mod zotero;

use nix::unistd::{access, AccessFlags};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use crate::config::BucketConfig;
use crate::error::AppResult;
use crate::state::AppState;

pub struct Serving {
    pub origin: String,
    pub task: JoinHandle<std::io::Result<()>>,
}

async fn recover(state: &AppState) -> AppResult<()> {
    let publishing = state.records.publishing().await?;
    state.store.clean_pending_replacements(&publishing).await
}

pub async fn serve(config: BucketConfig, host: &str, port: u16) -> std::io::Result<Serving> {
    let root_is_directory = tokio::fs::metadata(&config.root)
        .await
        .is_ok_and(|metadata| metadata.is_dir());
    if root_is_directory {
        layout::migrate(&config.root)?;
    }
    let state = AppState::new(config);
    if root_is_directory && access(&state.config.root, AccessFlags::W_OK).is_ok() {
        recover(&state).await.map_err(std::io::Error::other)?;
    }
    state.exporter.start(state.changes());
    let listener = TcpListener::bind((host, port)).await?;
    let origin = format!("http://{}", listener.local_addr()?);
    let router = app::router(state);
    let task = tokio::spawn(async move { axum::serve(listener, router).await });
    Ok(Serving { origin, task })
}
