use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    routing::{get, post},
};
use serde::Serialize;
use tower_http::{
    catch_panic::CatchPanicLayer,
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    trace::TraceLayer,
};

use crate::{
    config::Config,
    contract::{JobRequest, JobResult},
    error::AppError,
    executor::Executor,
};

#[derive(Clone)]
struct AppState {
    executor: Arc<Executor>,
    release_id: String,
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
    #[serde(rename = "releaseId")]
    release_id: String,
}

/// Largest request accepted: a batch of the most outputs validation allows, each with a long signed
/// URL, takes about 600 KiB.
const MAX_REQUEST_BYTES: usize = 1024 * 1024;

pub fn app(config: Config) -> Result<Router, AppError> {
    let release_id = config.release_id.clone();
    let state = AppState {
        executor: Arc::new(Executor::new(config)?),
        release_id,
    };
    Ok(Router::new()
        .route("/healthz", get(health))
        .route("/readyz", get(health))
        .route("/v1/jobs", post(create_job))
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BYTES))
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(SetRequestIdLayer::new(
            axum::http::HeaderName::from_static("x-request-id"),
            MakeRequestUuid,
        ))
        .layer(TraceLayer::new_for_http())
        .layer(CatchPanicLayer::new())
        .with_state(state))
}

async fn health(State(state): State<AppState>) -> (StatusCode, Json<Health>) {
    (
        StatusCode::OK,
        Json(Health {
            status: "ok",
            release_id: state.release_id,
        }),
    )
}

async fn create_job(
    State(state): State<AppState>,
    Json(request): Json<JobRequest>,
) -> Result<Json<JobResult>, AppError> {
    state.executor.execute(request).await.map(Json)
}

#[cfg(test)]
mod tests {
    use std::{
        net::{IpAddr, Ipv4Addr, SocketAddr},
        time::Duration,
    };

    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    use super::*;

    fn config() -> Config {
        Config {
            release_id: "test".to_owned(),
            bind_addr: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 8080),
            concurrency: 1,
            max_input_bytes: 1024,
            max_output_bytes: 1024,
            max_duration: Duration::from_secs(1),
            max_idempotency_entries: 10,
            allow_http_localhost: true,
            audio_workers: None,
            max_audio_duration: None,
        }
    }

    #[tokio::test]
    async fn health_endpoint_is_ready() {
        let response = app(config())
            .unwrap()
            .oneshot(Request::get("/readyz").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn request_body_is_bounded() {
        let response = app(config())
            .unwrap()
            .oneshot(
                Request::post("/v1/jobs")
                    .header("content-type", "application/json")
                    .body(Body::from(vec![b'x'; MAX_REQUEST_BYTES + 1]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn accepts_a_batch_of_the_most_outputs_with_long_signed_urls() {
        let signature = "a".repeat(900);
        let outputs: Vec<_> = (0..512)
            .map(|index| {
                serde_json::json!({
                    "type": "image",
                    "name": format!("output-{index}"),
                    "width": 80,
                    "source": "embedded_artwork",
                    "picture": index % 48,
                    "optional": true,
                    "output": { "url": format!("https://example.com/{index}?X-Amz-Signature={signature}") },
                })
            })
            .collect();
        let body = serde_json::to_vec(&serde_json::json!({
            "job_id": "large",
            "input": { "url": "https://example.com/input" },
            "operation": { "type": "batch", "outputs": outputs },
        }))
        .unwrap();
        let response = app(config())
            .unwrap()
            .oneshot(
                Request::post("/v1/jobs")
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_ne!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}
