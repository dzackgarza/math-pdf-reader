use std::collections::BTreeMap;
use std::convert::Infallible;

use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures::stream::Stream;
use futures::StreamExt;
use tokio::sync::{broadcast, watch};
use tokio_stream::wrappers::{BroadcastStream, WatchStream};

use crate::config::EVENT_KEEPALIVE;
use crate::contract::{ExtractionOutcome, MetadataEvent, OpenReader, StoredItem};
use crate::state::Shared;

#[derive(Clone, serde::Serialize)]
struct Activity {
    sha256: String,
    failure: Option<ExtractionOutcome>,
}

pub struct ExtractionRun<'a> {
    events: &'a Events,
    key: String,
    failure: Option<ExtractionOutcome>,
}

impl ExtractionRun<'_> {
    pub fn finish(&mut self, outcome: &ExtractionOutcome) {
        if !matches!(outcome, ExtractionOutcome::Succeeded { .. }) {
            self.failure = Some(outcome.clone());
        }
    }
}

impl Drop for ExtractionRun<'_> {
    fn drop(&mut self) {
        self.events.extraction.send_modify(|jobs| {
            if let Some(failure) = self.failure.take() {
                if let Some(job) = jobs.get_mut(&self.key) {
                    job.failure = Some(failure);
                }
            } else {
                jobs.remove(&self.key);
            }
        });
    }
}

pub struct Events {
    extraction: watch::Sender<BTreeMap<String, Activity>>,
    open_reader: broadcast::Sender<OpenReader>,
    metadata: broadcast::Sender<MetadataEvent>,
}

impl Events {
    pub fn new() -> Self {
        let (open_reader, _) = broadcast::channel(16);
        let (metadata, _) = broadcast::channel(64);
        Self {
            extraction: watch::channel(BTreeMap::new()).0,
            open_reader,
            metadata,
        }
    }

    pub fn extracting(&self, item: &StoredItem) -> ExtractionRun<'_> {
        let key = item.key.to_string();
        self.extraction.send_modify(|jobs| {
            jobs.insert(
                key.clone(),
                Activity {
                    sha256: item.provenance.original_sha256.to_string(),
                    failure: None,
                },
            );
        });
        ExtractionRun {
            events: self,
            key,
            failure: None,
        }
    }

    pub fn forget_extraction(&self, key: &str) {
        self.extraction
            .send_if_modified(|jobs| jobs.remove(key).is_some());
    }

    pub fn publish_open_reader(&self, event: OpenReader) {
        match self.open_reader.send(event) {
            Ok(_windows) => {}
            Err(broadcast::error::SendError(_unheard)) => {}
        }
    }

    pub fn publish_metadata(&self, event: MetadataEvent) {
        match self.metadata.send(event) {
            Ok(_windows) => {}
            Err(broadcast::error::SendError(_unheard)) => {}
        }
    }
}

impl Default for Events {
    fn default() -> Self {
        Self::new()
    }
}

fn event(name: &str, data: &impl serde::Serialize) -> Event {
    Event::default()
        .event(name)
        .data(serde_json::to_string(data).expect("an event serializes"))
}

fn broadcast<T: serde::Serialize + Clone + Send + 'static>(
    name: &'static str,
    sender: &broadcast::Sender<T>,
) -> impl Stream<Item = Result<Event, Infallible>> {
    BroadcastStream::new(sender.subscribe()).filter_map(move |received| async move {
        match received {
            Ok(sent) => Some(Ok(event(name, &sent))),
            Err(tokio_stream::wrappers::errors::BroadcastStreamRecvError::Lagged(_)) => None,
        }
    })
}

pub async fn stream(
    State(state): State<Shared>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let readers = broadcast("open-reader", &state.events.open_reader);
    let metadata = broadcast("metadata", &state.events.metadata);
    let extraction = WatchStream::new(state.events.extraction.subscribe())
        .map(|jobs| Ok(event("extraction", &jobs)));
    let exports = WatchStream::new(state.exporter.subscribe())
        .map(|exported| Ok(event("index-export", &exported)));
    let zotero =
        WatchStream::new(state.zotero.subscribe()).map(|health| Ok(event("zotero", &health)));
    Sse::new(futures::stream::select_all([
        readers.boxed(),
        extraction.boxed(),
        metadata.boxed(),
        exports.boxed(),
        zotero.boxed(),
    ]))
    .keep_alive(KeepAlive::new().interval(EVENT_KEEPALIVE).text("keepalive"))
}
