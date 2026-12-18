#[cfg(any(target_os = "windows", target_os = "android"))]
use std::collections::HashMap;
#[cfg(target_os = "windows")]
use std::{
    io::{Read, Write},
    net::TcpListener,
    time::Duration,
};

use tauri::AppHandle;
#[cfg(target_os = "android")]
use tauri::{Emitter, Manager};
#[cfg(target_os = "android")]
use tauri_plugin_opener::OpenerExt;
#[cfg(any(target_os = "windows", target_os = "android"))]
use url::Url;

#[cfg(any(target_os = "windows", target_os = "android"))]
use super::AuthError;
#[cfg(target_os = "android")]
use super::accounts::Accounts;
use super::manager::AuthManager;

impl AuthManager {
    #[cfg(target_os = "android")]
    pub(super) async fn start_android(&self, app: &AppHandle) -> Result<(), AuthError> {
        let (pending, authorize_url) =
            self.create_authorization(self.profile.android_redirect_uri().as_str().to_owned())?;
        self.save_pending_authorization(&pending)?;
        self.state.lock().await.pending = Some(pending);
        app.opener()
            .open_url(authorize_url.as_str(), None::<&str>)
            .map_err(|error| AuthError::Network(error.to_string()))
    }

    #[cfg(any(target_os = "windows", target_os = "android"))]
    pub(super) async fn handle_callback(&self, callback: &Url) -> Result<bool, AuthError> {
        #[cfg(target_os = "android")]
        let _callback = self.callback_lock.lock().await;
        let pending = self.state.lock().await.pending.clone();
        #[cfg(target_os = "android")]
        let pending = if pending.is_some() {
            pending
        } else {
            let stored = self.stored_pending_authorization()?;
            self.state.lock().await.pending = stored.clone();
            stored
        };
        let Some(pending) = pending else {
            return Ok(false);
        };
        if pending.origin != self.profile.origin().ascii_serialization()
            || callback.as_str().split('?').next() != pending.redirect_uri.split('?').next()
        {
            return Err(AuthError::InvalidResponse("Unexpected redirect URI".into()));
        }
        let parameters = callback.query_pairs().collect::<HashMap<_, _>>();
        if parameters.get("state").map(|value| value.as_ref()) != Some(pending.state.as_str()) {
            return Err(AuthError::InvalidResponse(
                "OAuth state did not match".into(),
            ));
        }
        if parameters.contains_key("error") {
            return Err(AuthError::Cancelled);
        }
        let code = parameters
            .get("code")
            .ok_or_else(|| AuthError::InvalidResponse("Authorization code is missing".into()))?;
        self.exchange_code(code, &pending).await?;
        #[cfg(target_os = "android")]
        self.delete_pending_authorization()?;
        Ok(true)
    }
}

#[cfg(target_os = "windows")]
pub(super) fn receive_loopback(listener: TcpListener) -> Result<Url, AuthError> {
    let port = listener
        .local_addr()
        .map_err(|error| AuthError::Network(error.to_string()))?
        .port();
    listener
        .set_nonblocking(false)
        .map_err(|error| AuthError::Network(error.to_string()))?;
    let (mut stream, _) = listener
        .accept()
        .map_err(|error| AuthError::Network(error.to_string()))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(300)))
        .map_err(|error| AuthError::Network(error.to_string()))?;
    let mut request = [0_u8; 8192];
    let count = stream
        .read(&mut request)
        .map_err(|error| AuthError::Network(error.to_string()))?;
    let text = String::from_utf8_lossy(&request[..count]);
    let target = text
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .ok_or_else(|| AuthError::InvalidResponse("Loopback request was malformed".into()))?;
    let callback = Url::parse(&format!("http://127.0.0.1:{port}{target}"))
        .map_err(|error| AuthError::InvalidResponse(error.to_string()))?;
    let html = "<!doctype html><meta charset=utf-8><title>Streamist</title><p>Streamist is connected. You can close this window.</p>";
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    stream
        .write_all(response.as_bytes())
        .map_err(|error| AuthError::Network(error.to_string()))?;
    Ok(callback)
}

pub fn install_deep_link_handler(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_deep_link::DeepLinkExt;
        let handle = app.clone();
        app.deep_link().on_open_url(move |event| {
            for callback in event.urls() {
                let app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    let accounts = app.state::<Accounts>();
                    let Ok(Some(flow)) = accounts.login() else {
                        return;
                    };
                    if callback.as_str().split('?').next()
                        != Some(flow.profile.android_redirect_uri().as_str())
                    {
                        return;
                    }
                    let result = match flow.handle_callback(&callback).await {
                        Ok(true) => accounts.finish(&flow).map(Some),
                        Ok(false) => Ok(None),
                        Err(error) => Err(error),
                    };
                    match result {
                        Ok(Some(path)) => {
                            // The page collects the path with native_auth_complete_redirect.
                            accounts.set_completed(path);
                            let _ = app.emit("native-auth://complete", Option::<String>::None);
                        }
                        Ok(None) => {}
                        Err(error) => {
                            let _ = app.emit("native-auth://complete", Some(error.to_string()));
                        }
                    }
                });
            }
        });
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}
