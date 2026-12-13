use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::io::AsyncWriteExt;
use url::Url;

use crate::auth::{
    AuthError, AuthManager,
    accounts::{Account, Accounts},
};

fn safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Offline files of `account`. The page names both the account and its user; they must agree.
fn media_directory(
    app: &AppHandle,
    account: &Account,
    user_id: &str,
) -> Result<std::path::PathBuf, AuthError> {
    if !safe_id(user_id) {
        return Err(AuthError::InvalidResponse("Invalid offline user id".into()));
    }
    if account.user_id != user_id {
        return Err(AuthError::Cancelled);
    }
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| AuthError::Credential(error.to_string()))?
        .join("offline")
        .join(&account.id)
        .join(user_id))
}

pub fn owns_file(app: &AppHandle, auth: &AuthManager, source: &str) -> bool {
    let Some(account) = auth.account.get() else {
        return false;
    };
    let Some(file) = Url::parse(source)
        .ok()
        .and_then(|url| url.to_file_path().ok())
    else {
        return false;
    };
    let Some(track_id) = file.file_stem().and_then(|id| id.to_str()) else {
        return false;
    };
    media_path(app, account, &account.user_id, track_id).is_ok_and(|expected| file == expected)
}

fn media_path(
    app: &AppHandle,
    account: &Account,
    user_id: &str,
    track_id: &str,
) -> Result<std::path::PathBuf, AuthError> {
    if !safe_id(track_id) {
        return Err(AuthError::InvalidResponse(
            "Invalid offline track id".into(),
        ));
    }
    Ok(media_directory(app, account, user_id)?.join(format!("{track_id}.media")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineDownload {
    bytes: u64,
    local_url: String,
}

#[tauri::command]
pub async fn native_media_download(
    app: AppHandle,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
    user_id: String,
    track_id: String,
    source_url: String,
) -> Result<OfflineDownload, AuthError> {
    let scope = accounts.scope(&account, &profile)?;
    let path = media_path(&app, scope.account(), &user_id, &track_id)?;
    let directory = path
        .parent()
        .ok_or_else(|| AuthError::Credential("Offline directory is unavailable".into()))?;
    tokio::fs::create_dir_all(directory)
        .await
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    let temporary = path.with_extension("download");
    let mut response = scope
        .media_response(&source_url, None)
        .await?
        .error_for_status()
        .map_err(|error| AuthError::Network(error.to_string()))?;
    let mut file = tokio::fs::File::create(&temporary)
        .await
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    let mut bytes = 0_u64;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| AuthError::Network(error.to_string()))?
    {
        bytes += chunk.len() as u64;
        file.write_all(&chunk)
            .await
            .map_err(|error| AuthError::Credential(error.to_string()))?;
    }
    file.flush()
        .await
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    drop(file);
    tokio::fs::rename(&temporary, &path)
        .await
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    let local_url = Url::from_file_path(&path)
        .map_err(|()| AuthError::Credential("Offline media path is invalid".into()))?
        .to_string();
    Ok(OfflineDownload { bytes, local_url })
}

#[tauri::command]
pub async fn native_media_remove(
    app: AppHandle,
    accounts: State<'_, Accounts>,
    account: String,
    user_id: String,
    track_id: String,
) -> Result<(), AuthError> {
    let session = accounts.session(&account)?;
    let account = session.account.get().ok_or(AuthError::Cancelled)?;
    let path = media_path(&app, account, &user_id, &track_id)?;
    match tokio::fs::remove_file(path).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(AuthError::Credential(error.to_string())),
    }
}

#[tauri::command]
pub async fn native_media_clear(
    app: AppHandle,
    accounts: State<'_, Accounts>,
    account: String,
    user_id: String,
) -> Result<(), AuthError> {
    let session = accounts.session(&account)?;
    let account = session.account.get().ok_or(AuthError::Cancelled)?;
    let directory = media_directory(&app, account, &user_id)?;
    match tokio::fs::remove_dir_all(directory).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(AuthError::Credential(error.to_string())),
    }
}
