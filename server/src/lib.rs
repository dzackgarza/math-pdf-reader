pub mod ai;
pub mod app;
pub mod app_build;
pub mod arxiv;
pub mod config;
pub mod contract;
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
pub mod library;
pub mod organization;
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

use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use crate::config::BucketConfig;
use crate::state::AppState;

pub struct Serving {
    pub origin: String,
    pub task: JoinHandle<std::io::Result<()>>,
}

pub async fn serve(config: BucketConfig, host: &str, port: u16) -> std::io::Result<Serving> {
    let root_is_directory = tokio::fs::metadata(&config.root)
        .await
        .is_ok_and(|metadata| metadata.is_dir());
    if root_is_directory {
        layout::migrate(&config.root)?;
    }
    let state = AppState::new(config);
    if root_is_directory {
        let _locked = state
            .organizations
            .lock()
            .await
            .map_err(|error| std::io::Error::other(format!("{error:?}")))?;
        state
            .store
            .clean_pending_replacements()
            .await
            .map_err(|error| std::io::Error::other(format!("{error:?}")))?;
    }
    if root_is_directory {
        let items = state
            .index
            .items()
            .await
            .map_err(|error| std::io::Error::other(format!("{error:?}")))?;
        extractions::reconcile(&state, items);
    }
    let listener = TcpListener::bind((host, port)).await?;
    let origin = format!("http://{}", listener.local_addr()?);
    let router = app::router(state);
    let task = tokio::spawn(async move { axum::serve(listener, router).await });
    Ok(Serving { origin, task })
}
