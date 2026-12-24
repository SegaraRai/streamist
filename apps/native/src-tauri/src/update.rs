//! Updates the installed app from the releases of the Streamist repository. The release's manifest
//! names its installer, whose signature must match the key in `tauri.production.conf.json`.

use std::{path::Path, time::Duration};

use serde::Serialize;
use tauri::{AppHandle, WebviewWindow, ipc::Channel};
use tauri_plugin_updater::{Error, UpdaterExt};

use crate::close_guard;

const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    version: String,
    /// Whether the app can install it. The portable app cannot: the installer would put a second
    /// copy elsewhere.
    installs: bool,
}

/// Only the production profile names where its releases are.
pub fn is_supported(config: &tauri::Config) -> bool {
    config.plugins.0.contains_key("updater")
}

/// The installer leaves its uninstaller next to the app.
fn is_installed(executable: &Path) -> bool {
    executable.with_file_name("uninstall.exe").is_file()
}

#[tauri::command]
pub fn update_supported(app: AppHandle) -> bool {
    is_supported(app.config())
}

async fn find(app: &AppHandle) -> Result<Option<tauri_plugin_updater::Update>, Error> {
    if !is_supported(app.config()) {
        return Ok(None);
    }
    app.updater_builder()
        .timeout(CHECK_TIMEOUT)
        .build()?
        .check()
        .await
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<AvailableUpdate>, Error> {
    let installs = is_installed(&std::env::current_exe()?);
    Ok(find(&app).await?.map(|update| AvailableUpdate {
        version: update.version,
        installs,
    }))
}

/// Downloads the newest version, then closes the app for the installer, which opens it again. It
/// returns only when the app stays open: nothing is newer, or the user keeps what closing would
/// break off. `progress` gets the downloaded share in percent.
#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    window: WebviewWindow,
    progress: Channel<u64>,
) -> Result<(), Error> {
    if !is_installed(&std::env::current_exe()?) {
        return Ok(());
    }
    let Some(update) = find(&app).await? else {
        return Ok(());
    };
    let mut received = 0;
    let mut told = 0;
    let package = update
        .download(
            |bytes, total| {
                received += bytes as u64;
                let percent = percent(received, total);
                if percent > told {
                    told = percent;
                    let _ = progress.send(percent);
                }
            },
            || {},
        )
        .await?;
    // Asked now and not before the download, as an upload may have started or ended since.
    if !close_guard::may_close(&window.as_ref().window()).await {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || update.install(package))
        .await
        .map_err(|error| std::io::Error::other(error.to_string()))?
}

fn percent(received: u64, total: Option<u64>) -> u64 {
    match total {
        Some(total) if total > 0 => (received * 100 / total).min(100),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_released_builds_look_for_updates() {
        let config = |source| serde_json::from_str::<tauri::Config>(source).unwrap();
        assert!(is_supported(&config(include_str!(
            "../tauri.production.conf.json"
        ))));
        assert!(!is_supported(&config(include_str!("../tauri.conf.json"))));
    }

    #[test]
    fn a_portable_app_is_not_installed() {
        let folder = std::env::temp_dir().join(format!("streamist-update-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let executable = folder.join("Streamist.exe");
        assert!(!is_installed(&executable));
        std::fs::write(folder.join("uninstall.exe"), b"").unwrap();
        assert!(is_installed(&executable));
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn progress_needs_a_known_size() {
        assert_eq!(percent(50, Some(200)), 25);
        assert_eq!(percent(300, Some(200)), 100);
        assert_eq!(percent(50, None), 0);
        assert_eq!(percent(0, Some(0)), 0);
    }
}
