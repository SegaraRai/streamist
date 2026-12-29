//! Prompts for confirmation before closing the window (or quitting for an update) while a page has
//! an active upload. Browsers handle `beforeunload` prompts natively; the desktop host implements
//! them here.

use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};

use serde::Deserialize;
use tauri::{Manager, State, WebviewWindow, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// Localized confirmation prompt text provided by the page.
#[derive(Clone, Deserialize)]
pub struct Question {
    title: String,
    message: String,
    close: String,
    stay: String,
}

#[derive(Default)]
pub struct CloseGuard {
    question: Mutex<Option<Question>>,
    asking: AtomicBool,
}

impl CloseGuard {
    pub fn set(&self, question: Option<Question>) {
        *self.question.lock().expect("no holder panics") = question;
    }
}

/// Registers or clears the close-confirmation prompt for the window.
#[tauri::command]
pub fn close_guard(guard: State<'_, CloseGuard>, question: Option<Question>) {
    guard.set(question);
}

/// Handles window close requests on Windows (Android has no closeable window; it only exits for updates).
#[cfg(target_os = "windows")]
pub fn on_window_event(window: &Window, event: &tauri::WindowEvent) {
    let tauri::WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if super::tray::take(window) {
        // Hiding to the tray does not interrupt ongoing page work.
        api.prevent_close();
        return;
    }
    let Some(question) = question(window) else {
        return;
    };
    api.prevent_close();
    ask(window, question, {
        let window = window.clone();
        move |close| {
            if close && let Err(error) = window.destroy() {
                log::warn!("could not close the window: {error}");
            }
        }
    });
}

/// Quits the app from the system tray, showing the confirmation dialog first if registered.
#[cfg(target_os = "windows")]
pub fn quit(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if question(&window.as_ref().window()).is_some() {
        // Show the window so the confirmation dialog has its parent context visible.
        super::tray::open(app);
    }
    tauri::async_runtime::spawn(async move {
        if may_close(&window.as_ref().window()).await
            && let Err(error) = window.destroy()
        {
            log::warn!("could not close the window: {error}");
        }
    });
}

/// Returns whether the app may close now, showing the confirmation dialog if one is registered.
pub async fn may_close(window: &Window) -> bool {
    let Some(question) = question(window) else {
        return true;
    };
    let (answer, answered) = tokio::sync::oneshot::channel();
    ask(window, question, move |close| {
        let _ = answer.send(close);
    });
    // If a confirmation dialog is already open, this request is dropped unanswered.
    answered.await.unwrap_or(false)
}

fn question(window: &Window) -> Option<Question> {
    window
        .state::<CloseGuard>()
        .question
        .lock()
        .expect("no holder panics")
        .clone()
}

/// Displays the confirmation dialog if one is not already open.
fn ask(window: &Window, question: Question, answer: impl FnOnce(bool) + Send + 'static) {
    if window
        .state::<CloseGuard>()
        .asking
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    let dialog = window
        .dialog()
        .message(question.message)
        .title(question.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            question.close,
            question.stay,
        ));
    #[cfg(target_os = "windows")]
    let dialog = dialog.parent(window);
    let window = window.clone();
    dialog.show(move |close| {
        window
            .state::<CloseGuard>()
            .asking
            .store(false, Ordering::SeqCst);
        answer(close);
    });
}

/// Clears any registered close guard when navigating to a new document.
pub fn on_page_load(window: &WebviewWindow) {
    window.state::<CloseGuard>().set(None);
}
