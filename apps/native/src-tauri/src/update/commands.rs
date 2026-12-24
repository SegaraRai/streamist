use serde::Serialize;
use tauri::{AppHandle, WebviewWindow, ipc::Channel};

use crate::close_guard;

use super::{is_supported, platform};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    version: String,
    /// Whether the app can install it, rather than only say that it exists.
    installs: bool,
    /// Whether the app opens again by itself after that.
    reopens: bool,
}

#[tauri::command]
pub fn update_supported(app: AppHandle) -> bool {
    is_supported(app.config())
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<AvailableUpdate>, String> {
    if !is_supported(app.config()) {
        return Ok(None);
    }
    Ok(platform::find(&app).await?.map(|update| AvailableUpdate {
        version: update.version,
        installs: platform::installs(),
        reopens: platform::REOPENS,
    }))
}

/// Downloads the newest version and replaces the app with it, which ends the app. It returns only
/// when the app stays open: nothing is newer, the user does not let the app install anything, or
/// they keep what closing would break off. `progress` gets the downloaded share in percent.
#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    window: WebviewWindow,
    progress: Channel<u64>,
) -> Result<(), String> {
    if !is_supported(app.config()) || !platform::prepare(&app).await? {
        return Ok(());
    }
    let Some(update) = platform::find(&app).await? else {
        return Ok(());
    };
    let mut told = 0;
    let package = platform::download(&app, &update, |received, total| {
        let percent = percent(received, total);
        if percent > told {
            told = percent;
            let _ = progress.send(percent);
        }
    })
    .await?;
    // Asked now and not before the download, as an upload may have started or ended since.
    if !close_guard::may_close(&window.as_ref().window()).await {
        return Ok(());
    }
    platform::install(&app, update, package).await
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
            "../../tauri.production.conf.json"
        ))));
        assert!(!is_supported(&config(include_str!(
            "../../tauri.conf.json"
        ))));
    }

    #[test]
    fn progress_needs_a_known_size() {
        assert_eq!(percent(50, Some(200)), 25);
        assert_eq!(percent(300, Some(200)), 100);
        assert_eq!(percent(50, None), 0);
        assert_eq!(percent(0, Some(0)), 0);
    }
}
