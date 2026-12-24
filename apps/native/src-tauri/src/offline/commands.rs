use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::auth::accounts::{Accounts, parse_profile};

use super::{Offline, OfflineError, OfflineTrack, Snapshot, folder::Progress};

/// Runs `action` on the store for an account the device is signed in to.
async fn run<T: Send + 'static>(
    offline: &Offline,
    accounts: &Accounts,
    account: String,
    profile: String,
    action: impl FnOnce(&Offline, &str, &str) -> Result<T, OfflineError> + Send + 'static,
) -> Result<T, OfflineError> {
    accounts.session(&account)?;
    parse_profile(&profile)?;
    let offline = offline.clone();
    tauri::async_runtime::spawn_blocking(move || action(&offline, &account, &profile))
        .await
        .map_err(OfflineError::failed)?
}

/// Where the music saved on this device is, as the settings show it.
#[derive(Debug, Serialize)]
pub struct FolderState {
    path: PathBuf,
    /// Whether the user chose it.
    chosen: bool,
    available: bool,
    moving: Option<Progress>,
}

/// Nothing where the system does not let an app keep its files in any folder.
#[tauri::command]
pub async fn offline_folder(offline: State<'_, Offline>) -> Result<Option<FolderState>, ()> {
    let folder = &offline.folder;
    Ok(cfg!(target_os = "windows").then(|| FolderState {
        path: folder.path(),
        chosen: folder.is_chosen(),
        available: folder.is_available(),
        moving: *folder.moving.lock().expect("no move panics"),
    }))
}

/// Asks for a folder and moves the saved music into it. It tells whether one was picked.
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn offline_folder_choose(
    window: tauri::WebviewWindow,
    offline: State<'_, Offline>,
    title: String,
) -> Result<bool, OfflineError> {
    use tauri_plugin_dialog::DialogExt;

    let (picked, folder) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .pick_folder(move |folder| {
            let _ = picked.send(folder);
        });
    let Some(folder) = folder.await.map_err(OfflineError::failed)? else {
        return Ok(false);
    };
    let folder = folder.into_path().map_err(OfflineError::failed)?;
    offline.move_to(Some(folder)).await?;
    Ok(true)
}

/// Moves the saved music back to where it is without a choice.
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn offline_folder_reset(offline: State<'_, Offline>) -> Result<(), OfflineError> {
    offline.move_to(None).await
}

#[tauri::command]
pub async fn offline_snapshot(
    offline: State<'_, Offline>,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
) -> Result<Snapshot, OfflineError> {
    #[cfg(target_os = "windows")]
    let auth = accounts.session(&account)?;
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut snapshot = run(&offline, &accounts, account, profile, Offline::snapshot).await?;
    // The media store finds the saved file itself, so that a track has one address whether or not
    // it is saved.
    #[cfg(target_os = "windows")]
    for track in &mut snapshot.saved {
        track.url = auth.media_source_for_path(&track.media_path).into();
    }
    Ok(snapshot)
}

#[tauri::command]
pub async fn offline_save(
    offline: State<'_, Offline>,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
    tracks: Vec<OfflineTrack>,
) -> Result<(), OfflineError> {
    run(
        &offline,
        &accounts,
        account,
        profile,
        |offline, account, profile| {
            if !offline.reach()? {
                return Err(OfflineError::Unavailable);
            }
            let free = fs4::available_space(offline.folder.path())?;
            offline.save(account, profile, tracks, free)
        },
    )
    .await
}

#[tauri::command]
pub async fn offline_remove(
    offline: State<'_, Offline>,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
    ids: Vec<String>,
) -> Result<(), OfflineError> {
    run(
        &offline,
        &accounts,
        account,
        profile,
        move |offline, account, profile| offline.remove(account, profile, &ids),
    )
    .await
}
