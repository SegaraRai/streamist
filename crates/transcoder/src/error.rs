#[cfg(feature = "server")]
use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
#[cfg(feature = "server")]
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("invalid job: {0}")]
    Invalid(String),
    #[error("job_id is already in use with a different request")]
    IdempotencyConflict,
    #[error("job is already running")]
    AlreadyRunning,
    #[error("transcoder is at its concurrency limit")]
    Busy,
    #[error("upstream request failed: {0}")]
    Upstream(String),
    #[error("input or output exceeded the configured size limit")]
    SizeLimit,
    #[error("media command failed: {0}")]
    Media(String),
    #[error("job timed out")]
    Timeout,
    #[error("internal error: {0}")]
    Internal(String),
}

#[cfg(feature = "server")]
#[derive(Serialize)]
struct ErrorBody {
    error: &'static str,
    message: String,
}

#[cfg(feature = "server")]
impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code) = match self {
            Self::Invalid(_) => (StatusCode::BAD_REQUEST, "invalid_job"),
            Self::IdempotencyConflict => (StatusCode::CONFLICT, "idempotency_conflict"),
            // The caller waits for the job as it does for a busy transcoder, then gets its result.
            Self::AlreadyRunning => (StatusCode::TOO_MANY_REQUESTS, "already_running"),
            Self::Busy => (StatusCode::TOO_MANY_REQUESTS, "busy"),
            Self::SizeLimit => (StatusCode::PAYLOAD_TOO_LARGE, "size_limit"),
            Self::Timeout => (StatusCode::GATEWAY_TIMEOUT, "timeout"),
            Self::Upstream(_) | Self::Media(_) => (StatusCode::BAD_GATEWAY, "processing_failed"),
            Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal"),
        };
        (
            status,
            Json(ErrorBody {
                error: code,
                message: self.to_string(),
            }),
        )
            .into_response()
    }
}
