use std::process::ExitCode;

#[cfg(feature = "server")]
use streamist_transcoder::{app, config::Config, verify_runtime};
#[cfg(feature = "server")]
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let result = match args.first().and_then(|command| command.to_str()) {
        Some("local") => streamist_transcoder::convert_local().await,
        Some("hash") => streamist_transcoder::hash_local(&args[1..]),
        _ => return serve().await,
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(not(feature = "server"))]
async fn serve() -> ExitCode {
    eprintln!("usage: streamist-transcoder local INPUT < request.json > result.json");
    eprintln!("{}", streamist_transcoder::HASH_USAGE);
    ExitCode::from(2)
}

#[cfg(feature = "server")]
async fn serve() -> ExitCode {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(EnvFilter::from_default_env())
        .init();

    if std::env::args().nth(1).as_deref() == Some("healthcheck") {
        return healthcheck().await;
    }

    let config = match Config::from_env() {
        Ok(config) => config,
        Err(error) => {
            tracing::error!(%error, "invalid configuration");
            return ExitCode::FAILURE;
        }
    };
    let bind_addr = config.bind_addr;
    if let Err(error) = verify_runtime() {
        tracing::error!(%error, "media runtime is not ready");
        return ExitCode::FAILURE;
    }
    let router = match app(config) {
        Ok(router) => router,
        Err(error) => {
            tracing::error!(%error, "failed to create application");
            return ExitCode::FAILURE;
        }
    };
    let listener = match tokio::net::TcpListener::bind(bind_addr).await {
        Ok(listener) => listener,
        Err(error) => {
            tracing::error!(%error, %bind_addr, "failed to bind listener");
            return ExitCode::FAILURE;
        }
    };
    tracing::info!(%bind_addr, "transcoder listening");
    if let Err(error) = axum::serve(listener, router)
        .with_graceful_shutdown(shutdown())
        .await
    {
        tracing::error!(%error, "server stopped unexpectedly");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

#[cfg(feature = "server")]
async fn healthcheck() -> ExitCode {
    let address = std::env::var("HEALTHCHECK_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:8080/readyz".to_owned());
    match reqwest::get(address).await {
        Ok(response) if response.status().is_success() => ExitCode::SUCCESS,
        _ => ExitCode::FAILURE,
    }
}

#[cfg(feature = "server")]
async fn shutdown() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("failed to install Ctrl+C handler");
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install SIGTERM handler")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}
