#[cfg(any(target_os = "windows", target_os = "android"))]
use std::collections::HashMap;
#[cfg(target_os = "windows")]
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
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

/// Waits for the browser to come back. It is left without an answer until `answer_loopback`.
#[cfg(target_os = "windows")]
pub(super) fn receive_loopback(listener: TcpListener) -> Result<(Url, TcpStream), AuthError> {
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
    Ok((callback, stream))
}

/// How a sign-in ended, as the server's page and `SIGN_IN_RESULTS` in `packages/core` name it.
#[cfg(target_os = "windows")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum SignInResult {
    Connected,
    Declined,
    Failed,
}

#[cfg(target_os = "windows")]
impl SignInResult {
    pub(super) fn of<T>(callback: &Url, result: &Result<T, AuthError>) -> Self {
        let declined = callback
            .query_pairs()
            .any(|(name, value)| name == "error" && value == "access_denied");
        match result {
            Ok(_) => Self::Connected,
            Err(AuthError::Cancelled) if declined => Self::Declined,
            Err(_) => Self::Failed,
        }
    }

    fn page(self) -> &'static str {
        match self {
            Self::Connected => "oauth/done?result=connected",
            Self::Declined => "oauth/done?result=declined",
            Self::Failed => "oauth/done?result=failed",
        }
    }

    /// What the browser shows where the server has no page for it.
    fn text(self) -> &'static str {
        match self {
            Self::Connected => "Streamist is connected. You can close this window.",
            Self::Declined => "You did not connect Streamist. You can close this window.",
            Self::Failed => "Streamist could not be connected. Start again from the app.",
        }
    }
}

#[cfg(target_os = "windows")]
fn loopback_response(result: SignInResult, page: Option<&Url>) -> String {
    let common = "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close";
    if let Some(page) = page {
        return format!(
            "HTTP/1.1 303 See Other\r\nLocation: {page}\r\nContent-Length: 0\r\n{common}\r\n\r\n"
        );
    }
    let html = format!(
        "<!doctype html><meta charset=utf-8><title>Streamist</title><p>{}</p>",
        result.text()
    );
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n{common}\r\n\r\n{html}",
        html.len(),
    )
}

#[cfg(target_os = "windows")]
impl AuthManager {
    /// Tells the browser how the sign-in ended, on the server's page if it has one. The sign-in
    /// stands however this goes.
    pub(super) async fn answer_loopback(&self, mut stream: TcpStream, result: SignInResult) {
        let page = self.profile.endpoint(result.page());
        let exists = self
            .client
            .head(page.clone())
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_ok_and(|response| response.status() == reqwest::StatusCode::OK);
        let response = loopback_response(result, exists.then_some(&page));
        let _ = tauri::async_runtime::spawn_blocking(move || stream.write_all(response.as_bytes()))
            .await;
    }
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

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn tells_the_browser_how_the_sign_in_ended() {
        let url = |query: &str| {
            Url::parse(&format!("http://127.0.0.1:49152/oauth/callback?{query}")).unwrap()
        };
        let cancelled = || Err::<(), _>(AuthError::Cancelled);
        assert_eq!(
            SignInResult::of(&url("code=x"), &Ok(())),
            SignInResult::Connected
        );
        assert_eq!(
            SignInResult::of(&url("error=access_denied"), &cancelled()),
            SignInResult::Declined
        );
        assert_eq!(
            SignInResult::of(&url("error=invalid_scope"), &cancelled()),
            SignInResult::Failed
        );
        assert_eq!(
            SignInResult::of(
                &url("code=x"),
                &Err::<(), _>(AuthError::Network("offline".into()))
            ),
            SignInResult::Failed
        );
    }

    #[test]
    fn sends_the_browser_to_the_servers_page_or_says_it_itself() {
        let page = Url::parse("https://streamist.example/oauth/done?result=connected").unwrap();
        let response = loopback_response(SignInResult::Connected, Some(&page));
        assert!(response.starts_with("HTTP/1.1 303 "));
        assert!(response.contains(&format!("\r\nLocation: {page}\r\n")));
        let response = loopback_response(SignInResult::Failed, None);
        assert!(response.starts_with("HTTP/1.1 200 "));
        assert!(response.contains("could not be connected"));
    }
}
