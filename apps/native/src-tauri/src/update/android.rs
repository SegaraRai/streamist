//! Android APK update downloader and installer handoff (Android verifies matching signing keys).

use std::{path::PathBuf, time::Duration};

use tauri::{AppHandle, Manager, Wry, plugin::TauriPlugin};
use tauri_plugin_streamist_update::StreamistUpdateExt;
use tokio::io::AsyncWriteExt;

pub use super::manifest::Update;
use super::manifest::newer;

/// Android does not automatically relaunch an app after replacing its APK.
pub const REOPENS: bool = false;

const TIMEOUT: Duration = Duration::from_secs(30);

pub fn init() -> TauriPlugin<Wry> {
    tauri_plugin_streamist_update::init()
}

pub fn installs() -> bool {
    true
}

/// Checks whether the app has permission to install packages (granted once in Android settings).
pub async fn prepare(app: &AppHandle) -> Result<bool, String> {
    app.streamist_update().allow().await
}

fn client() -> Result<reqwest::Client, String> {
    crate::tls::with_mozilla_roots(reqwest::Client::builder())
        .and_then(|client| {
            client
                .connect_timeout(TIMEOUT)
                // Per-chunk read timeout rather than total timeout, to tolerate slow downloads.
                .read_timeout(TIMEOUT)
                .build()
        })
        .map_err(|error| error.to_string())
}

async fn get(url: &str) -> Result<reqwest::Response, String> {
    client()?
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| error.to_string())
}

pub async fn find(app: &AppHandle) -> Result<Option<Update>, String> {
    let endpoint = app.config().plugins.0["updater"]["endpoints"][0]
        .as_str()
        .ok_or("the updater has no endpoint")?;
    let manifest = get(endpoint)
        .await?
        .bytes()
        .await
        .map_err(|error| error.to_string())?;
    newer(&manifest, &app.package_info().version)
}

/// Downloads the APK into the app cache directory (which Android may clear under storage pressure).
pub async fn download(
    app: &AppHandle,
    update: &Update,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> Result<PathBuf, String> {
    let folder = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let path = folder.join("update.apk");
    let mut response = get(update.url.as_str()).await?;
    let total = response.content_length();
    let mut received = 0;
    let write = async {
        tokio::fs::create_dir_all(&folder).await?;
        let mut file = tokio::fs::File::create(&path).await?;
        while let Some(piece) = response.chunk().await.map_err(std::io::Error::other)? {
            file.write_all(&piece).await?;
            received += piece.len() as u64;
            on_progress(received, total);
        }
        file.sync_all().await
    };
    write
        .await
        .map_err(|error: std::io::Error| error.to_string())?;
    Ok(path)
}

pub async fn install(app: &AppHandle, _update: Update, package: PathBuf) -> Result<(), String> {
    app.streamist_update().install(&package).await
}
