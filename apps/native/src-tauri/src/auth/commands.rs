#[cfg(target_os = "windows")]
use std::net::TcpListener;

use tauri::{AppHandle, State};
#[cfg(target_os = "windows")]
use tauri_plugin_opener::OpenerExt;

use crate::{media_store::MediaStore, offline::Offline};

#[cfg(target_os = "windows")]
use super::login::{SignInResult, receive_loopback};
use super::{AuthError, accounts::Accounts};

#[tauri::command]
pub async fn native_auth_status(
    accounts: State<'_, Accounts>,
    account: String,
) -> Result<bool, AuthError> {
    let session = match accounts.session(&account) {
        Ok(session) => session,
        Err(AuthError::Cancelled) => return Ok(false),
        Err(error) => return Err(error),
    };
    Ok(session.stored_refresh_token()?.is_some()
        || session.state.lock().await.access_token.is_some())
}

/// Starts signing in to `server`. On Windows the flow completes here and the result is the path
/// that opens the account; on Android it completes through the application callback.
#[tauri::command]
pub async fn native_auth_login(
    app: AppHandle,
    server: String,
    accounts: State<'_, Accounts>,
) -> Result<Option<String>, AuthError> {
    #[cfg(target_os = "android")]
    {
        accounts.begin(server)?.start_android(&app).await?;
        Ok(None)
    }

    #[cfg(target_os = "windows")]
    {
        let flow = accounts.begin(server)?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|error| AuthError::Network(error.to_string()))?;
        let port = listener
            .local_addr()
            .map_err(|error| AuthError::Network(error.to_string()))?
            .port();
        let (pending, authorize_url) =
            flow.create_authorization(format!("http://127.0.0.1:{port}/oauth/callback"))?;
        flow.state.lock().await.pending = Some(pending.clone());
        app.opener()
            .open_url(authorize_url.as_str(), None::<&str>)
            .map_err(|error| AuthError::Network(error.to_string()))?;
        let (callback, browser) =
            tauri::async_runtime::spawn_blocking(move || receive_loopback(listener))
                .await
                .map_err(|error| AuthError::Network(error.to_string()))??;
        let result = match flow.handle_callback(&callback).await {
            Ok(true) => accounts.finish(&flow).map(Some),
            Ok(false) => Err(AuthError::Cancelled),
            Err(error) => Err(error),
        };
        // Beside the app, which goes on at once.
        let ended = SignInResult::of(&callback, &result);
        tauri::async_runtime::spawn(async move { flow.answer_loopback(browser, ended).await });
        result
    }

    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = (app, server, accounts);
        Err(AuthError::Unsupported)
    }
}

#[tauri::command]
pub async fn native_auth_logout(
    accounts: State<'_, Accounts>,
    offline: State<'_, Offline>,
    media: State<'_, MediaStore>,
    account: String,
) -> Result<(), AuthError> {
    sign_out(&accounts, &offline, &media, &account).await
}

/// Signs `account` out and removes what the device keeps of it.
pub async fn sign_out(
    accounts: &Accounts,
    offline: &Offline,
    media: &MediaStore,
    account: &str,
) -> Result<(), AuthError> {
    accounts.logout(account).await?;
    offline
        .forget(account)
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    media
        .forget(account)
        .map_err(|error| AuthError::Credential(error.to_string()))
}

/// Completes an Android sign-in whose callback arrived while the page was away, and returns the
/// path that opens the new account.
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn native_auth_complete_redirect(
    app: AppHandle,
    accounts: State<'_, Accounts>,
) -> Result<Option<String>, AuthError> {
    use tauri_plugin_deep_link::DeepLinkExt;

    // Android can restore the WebView after the native handler has already exchanged the code.
    // The completion event is then legitimately missed; the handler leaves its result here.
    if let Some(path) = accounts.take_completed() {
        return Ok(Some(path));
    }
    let Some(flow) = accounts.login()? else {
        return Ok(None);
    };
    let expected_base = flow.profile.android_redirect_uri().as_str().to_owned();
    let Some(callbacks) = app
        .deep_link()
        .get_current()
        .map_err(|error| AuthError::InvalidResponse(error.to_string()))?
    else {
        return Ok(None);
    };
    for callback in callbacks {
        if callback.as_str().split('?').next() == Some(expected_base.as_str()) {
            return if flow.handle_callback(&callback).await? {
                accounts.finish(&flow).map(Some)
            } else {
                Ok(None)
            };
        }
    }
    Ok(None)
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn native_auth_complete_redirect() -> Result<Option<String>, AuthError> {
    Ok(None)
}
