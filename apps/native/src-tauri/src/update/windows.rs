//! Windows self-updater using Tauri's updater plugin, verified against the public key in
//! `tauri.production.conf.json`.

use std::{path::Path, time::Duration};

use tauri::{AppHandle, Wry, plugin::TauriPlugin};
use tauri_plugin_updater::UpdaterExt;

pub use tauri_plugin_updater::Update;

/// The NSIS installer automatically relaunches the app after updating.
pub const REOPENS: bool = true;

const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

pub fn init() -> TauriPlugin<Wry, tauri_plugin_updater::Config> {
    tauri_plugin_updater::Builder::new().build()
}

/// Returns `true` for installed builds; portable builds cannot self-update because the installer
/// would install a separate copy elsewhere.
pub fn installs() -> bool {
    std::env::current_exe().is_ok_and(|executable| is_installed(&executable))
}

/// Detects an installed build by checking for `uninstall.exe` beside the executable.
fn is_installed(executable: &Path) -> bool {
    executable.with_file_name("uninstall.exe").is_file()
}

/// Returns whether this build can perform an in-place update.
pub async fn prepare(_app: &AppHandle) -> Result<bool, String> {
    Ok(installs())
}

pub async fn find(app: &AppHandle) -> Result<Option<Update>, String> {
    app.updater_builder()
        .timeout(CHECK_TIMEOUT)
        .configure_client(crate::proxy::with_https_proxy)
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| error.to_string())
}

pub async fn download(
    _app: &AppHandle,
    update: &Update,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> Result<Vec<u8>, String> {
    let mut received = 0;
    update
        .download(
            |bytes, total| {
                received += bytes as u64;
                on_progress(received, total);
            },
            || {},
        )
        .await
        .map_err(|error| error.to_string())
}

pub async fn install(_app: &AppHandle, update: Update, package: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || update.install(package))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
