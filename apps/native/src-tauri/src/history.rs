//! Manages the webview's navigation history. Web pages can replace their own history entry, but
//! cannot clear surrounding entries.

use tauri::WebviewWindow;

/// Clears all navigation history entries except the current page. Called after sign-out so
/// back/forward navigation cannot return to pages belonging to the signed-out account.
#[cfg(any(target_os = "windows", target_os = "android"))]
#[tauri::command]
pub async fn history_forget(window: WebviewWindow) -> Result<(), String> {
    let (done, finished) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |webview| {
            forget(&webview, move |result| {
                let _ = done.send(result);
            });
        })
        .map_err(|error| error.to_string())?;
    finished
        .await
        .map_err(|_| "the web view did not answer".to_owned())?
}

#[cfg(not(any(target_os = "windows", target_os = "android")))]
#[tauri::command]
pub async fn history_forget(_window: WebviewWindow) -> Result<(), String> {
    Err("not supported on this platform".to_owned())
}

/// Clears navigation history via the WebView2 DevTools protocol, as WebView2 lacks a native API.
#[cfg(target_os = "windows")]
fn forget(
    webview: &tauri::webview::PlatformWebview,
    done: impl FnOnce(Result<(), String>) + Send + 'static,
) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::w;

    let completed =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, _| {
            done(result.map_err(|error| error.to_string()));
            Ok(())
        }));
    // SAFETY: the web view is alive here, on its own thread, and keeps the handler itself.
    let called = unsafe {
        webview.controller().CoreWebView2().and_then(|webview| {
            webview.CallDevToolsProtocolMethod(
                w!("Page.resetNavigationHistory"),
                w!("{}"),
                &completed,
            )
        })
    };
    if let Err(error) = called {
        log::warn!("could not forget the pages before: {error}");
    }
}

#[cfg(target_os = "android")]
fn forget(
    webview: &tauri::webview::PlatformWebview,
    done: impl FnOnce(Result<(), String>) + Send + 'static,
) {
    webview.jni_handle().exec(move |env, _, webview| {
        done(
            env.call_method(webview, "clearHistory", "()V", &[])
                .map(|_| ())
                .map_err(|error| error.to_string()),
        );
    });
}
