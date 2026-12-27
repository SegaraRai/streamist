use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use serde_json::Value;
use tokio::io::AsyncWriteExt;

use crate::auth::{AuthError, accounts::Accounts};

use super::{Backend, Conversions, Problem, leash::Leash};

const BINARY: &str = "streamist-transcoder.exe";

/// Maximum idle duration before a download stream is treated as stalled.
const STALL_TIMEOUT: Duration = Duration::from_secs(60);

/// Local conversion backend backed by the bundled transcoder binary.
pub struct Transcoder {
    accounts: Accounts,
    client: reqwest::Client,
    binary: PathBuf,
    leash: Leash,
}

/// Locates the transcoder binary alongside the app executable (or in `target/release` for debug builds).
fn locate() -> Option<PathBuf> {
    let app = std::env::current_exe().ok()?;
    let beside = app.parent()?;
    let built = cfg!(debug_assertions).then(|| beside.with_file_name("release"));
    [Some(beside.to_owned()), built]
        .into_iter()
        .flatten()
        .map(|directory| directory.join(BINARY))
        .find(|binary| binary.is_file())
}

impl Backend for Transcoder {
    async fn api(
        &self,
        account: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<(u16, Value), Problem> {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            reqwest::header::CONTENT_TYPE,
            reqwest::header::HeaderValue::from_static("application/json"),
        );
        let method = if body.is_some() {
            reqwest::Method::POST
        } else {
            reqwest::Method::GET
        };
        let answer = async {
            let body = body.map(|body| body.to_string().into_bytes());
            self.accounts
                .session(account)?
                .api_response(&method, path, &headers, body.unwrap_or_default(), None)
                .await
        }
        .await;
        match answer {
            Ok((status, _, body)) => Ok((
                status.as_u16(),
                serde_json::from_slice(&body).unwrap_or_default(),
            )),
            Err(AuthError::Cancelled) => Err(Problem::SignedOut),
            Err(error) => Err(Problem::Interrupted(error.to_string())),
        }
    }

    async fn download(&self, url: &str, file: &Path) -> Result<(), Problem> {
        let network = |error: reqwest::Error| {
            // Strip the signed URL from the error message to avoid leaking credentials.
            Problem::Interrupted(error.without_url().to_string())
        };
        let stalled = |_| Problem::Interrupted("the download stalled".into());
        let disk = |error: std::io::Error| Problem::Failed(error.to_string());
        let mut response = tokio::time::timeout(STALL_TIMEOUT, self.client.get(url).send())
            .await
            .map_err(stalled)?
            .map_err(network)?
            .error_for_status()
            .map_err(network)?;
        let mut output = tokio::fs::File::create(file).await.map_err(disk)?;
        while let Some(chunk) = tokio::time::timeout(STALL_TIMEOUT, response.chunk())
            .await
            .map_err(stalled)?
            .map_err(network)?
        {
            output.write_all(&chunk).await.map_err(disk)?;
        }
        output.sync_all().await.map_err(disk)
    }

    async fn convert(&self, input: &Path, request: &Value) -> Result<Value, String> {
        use windows::Win32::System::Threading::{BELOW_NORMAL_PRIORITY_CLASS, CREATE_NO_WINDOW};

        let text = |error: std::io::Error| error.to_string();
        let mut child = tokio::process::Command::new(&self.binary)
            .arg("local")
            .arg(input)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW.0 | BELOW_NORMAL_PRIORITY_CLASS.0)
            .kill_on_drop(true)
            .spawn()
            .map_err(text)?;
        self.leash.hold(&child);
        let mut stdin = child.stdin.take().expect("the input is piped");
        stdin
            .write_all(request.to_string().as_bytes())
            .await
            .map_err(text)?;
        drop(stdin);
        let output = child.wait_with_output().await.map_err(text)?;
        if output.status.success() {
            return serde_json::from_slice(&output.stdout).map_err(|error| error.to_string());
        }
        let errors = String::from_utf8_lossy(&output.stderr);
        Err(match errors.trim().lines().last() {
            Some(error) => error.to_owned(),
            None => format!("The transcoder stopped: {}", output.status),
        })
    }
}

/// Starts the background conversion worker if the transcoder binary is available.
pub fn start(data: &Path, accounts: Accounts) -> std::io::Result<Option<Conversions>> {
    let Some(binary) = locate() else {
        return Ok(None);
    };
    let conversions = Conversions::open(
        data,
        Transcoder {
            accounts,
            client: reqwest::Client::new(),
            binary,
            leash: Leash::new(),
        },
    )?;
    tauri::async_runtime::spawn(conversions.clone().run());
    Ok(Some(conversions))
}
