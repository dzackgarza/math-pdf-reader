use axum::extract::Request;
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;

use crate::contract::{ApiError, ApiErrorError, ApiErrorErrorKind, NonEmpty};

#[derive(Debug)]
pub enum AppError {
    Api {
        status: StatusCode,
        kind: ApiErrorErrorKind,
        message: String,
    },
    Zotero(String),
    Internal(String),
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn api(status: StatusCode, kind: ApiErrorErrorKind, message: impl Into<String>) -> Self {
        Self::Api {
            status,
            kind,
            message: message.into(),
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::api(
            StatusCode::BAD_REQUEST,
            ApiErrorErrorKind::InvalidRequest,
            message,
        )
    }

    pub fn unknown_item(key: &str) -> Self {
        Self::api(
            StatusCode::NOT_FOUND,
            ApiErrorErrorKind::UnknownItem,
            format!("no stored PDF has key {key}"),
        )
    }

    pub fn store_failed(message: impl std::fmt::Display) -> Self {
        Self::api(
            StatusCode::INTERNAL_SERVER_ERROR,
            ApiErrorErrorKind::StoreFailed,
            message.to_string(),
        )
    }

    pub fn internal(error: impl std::fmt::Display) -> Self {
        Self::Internal(error.to_string())
    }

    pub fn message(&self) -> &str {
        match self {
            Self::Api { message, .. } | Self::Zotero(message) | Self::Internal(message) => message,
        }
    }

    fn parts(self) -> (StatusCode, ApiErrorErrorKind, String) {
        match self {
            Self::Api {
                status,
                kind,
                message,
            } => (status, kind, message),
            Self::Zotero(message) => (
                StatusCode::BAD_GATEWAY,
                ApiErrorErrorKind::ZoteroFailed,
                message,
            ),
            Self::Internal(message) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                ApiErrorErrorKind::Internal,
                message,
            ),
        }
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.message())
    }
}

impl std::error::Error for AppError {}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        Self::internal(error)
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(error: rusqlite::Error) -> Self {
        Self::internal(error)
    }
}

impl From<serde_json::Error> for AppError {
    fn from(error: serde_json::Error) -> Self {
        Self::internal(error)
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, kind, message) = self.parts();
        let failure = Failure(format!("{kind}: {message}"));
        let message = NonEmpty::try_from(message).expect("every error names what failed");
        let mut response = (
            status,
            Json(ApiError {
                error: ApiErrorError { kind, message },
            }),
        )
            .into_response();
        response.extensions_mut().insert(failure);
        response
    }
}

#[derive(Clone)]
struct Failure(String);

pub async fn log_failures(request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let response = next.run(request).await;
    let status = response.status();
    if status.is_client_error() || status.is_server_error() {
        match response.extensions().get::<Failure>() {
            Some(Failure(failure)) => {
                eprintln!("pdf-bucket: {} {method} {path}: {failure}", status.as_u16());
            }
            None => eprintln!("pdf-bucket: {} {method} {path}", status.as_u16()),
        }
    }
    response
}
