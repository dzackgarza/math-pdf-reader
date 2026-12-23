use axum::body::Bytes;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use rusqlite::{Connection, Transaction};
use serde::Serialize;

use crate::contract::{
    ReadingSession, ReadingSessionItem, ReadingSessionPagesItem, ReadingSessionReport,
};
use crate::error::AppResult;
use crate::organization::{column, text_column};
use crate::state::{parse_body, Shared};

pub fn sessions(connection: &Connection) -> AppResult<Vec<ReadingSession>> {
    connection
        .prepare("SELECT session FROM reading_sessions ORDER BY sequence")?
        .query_map([], |row| row.get::<_, String>(0))?
        .map(|session| column(&session?))
        .collect()
}

pub fn insert_sessions(
    transaction: &Transaction<'_>,
    sessions: &[ReadingSession],
) -> AppResult<()> {
    for session in sessions {
        transaction
            .prepare_cached(
                "INSERT INTO reading_sessions (id, sequence, session)
                 SELECT ?1, COALESCE(MAX(sequence) + 1, 0), ?2 FROM reading_sessions",
            )?
            .execute([session.id.to_string(), text_column(session)?])?;
    }
    Ok(())
}

fn upsert(transaction: &Transaction<'_>, session: ReadingSession) -> AppResult<()> {
    transaction.execute(
        "DELETE FROM reading_sessions WHERE id = ?1",
        [session.id.to_string()],
    )?;
    insert_sessions(transaction, &[session])
}

#[derive(Serialize)]
struct Recorded {
    id: uuid::Uuid,
}

async fn list(State(state): State<Shared>) -> AppResult<Json<Vec<ReadingSession>>> {
    Ok(Json(state.records.read(sessions)?))
}

async fn report(State(state): State<Shared>, body: Bytes) -> AppResult<Json<Recorded>> {
    let report: ReadingSessionReport = parse_body(&body)?;
    let indexed = state.require(&report.key).await?;
    let stored = indexed.stored;
    let session = ReadingSession {
        id: report.id,
        key: report.key,
        opened_at: report.opened_at,
        last_seen_at: report.last_seen_at,
        pages: report
            .pages
            .into_iter()
            .map(|page| ReadingSessionPagesItem {
                page: page.page,
                seconds: page.seconds,
            })
            .collect(),
        item: ReadingSessionItem {
            title: stored.title.text,
            authors: stored.authors,
            year: stored.year,
            abstract_: stored.abstract_,
            pdf_url: stored.provenance.pdf_url,
        },
    };
    state
        .records
        .write(|transaction| upsert(transaction, session))?;
    Ok(Json(Recorded { id: report.id }))
}

pub fn routes() -> Router<Shared> {
    Router::new().route("/api/reading-sessions", get(list).post(report))
}
