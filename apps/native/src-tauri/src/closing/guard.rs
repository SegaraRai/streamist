//! Asks before the window closes, or the app for an update, while a page is uploading, which
//! closing would break off. A browser asks by itself when a page wants it to; a window has to do
//! it here.

use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};

use serde::Deserialize;
use tauri::{Manager, State, WebviewWindow, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// The question in the page's language.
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

/// Makes the window ask `question` before it closes, or nothing again.
#[tauri::command]
pub fn close_guard(guard: State<'_, CloseGuard>, question: Option<Question>) {
    guard.set(question);
}

/// Android has no window to close; the app closes there only for an update.
#[cfg(target_os = "windows")]
pub fn on_window_event(window: &Window, event: &tauri::WindowEvent) {
    let tauri::WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if super::tray::take(window) {
        // Nothing is broken off.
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
                eprintln!("could not close the window: {error}");
            }
        }
    });
}

/// Ends the app from the notification area, after asking where a page wants it to.
#[cfg(target_os = "windows")]
pub fn quit(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if question(&window.as_ref().window()).is_some() {
        // The question belongs to what the window shows.
        super::tray::open(app);
    }
    tauri::async_runtime::spawn(async move {
        if may_close(&window.as_ref().window()).await
            && let Err(error) = window.destroy()
        {
            eprintln!("could not close the window: {error}");
        }
    });
}

/// Whether the app may close now, after asking where a page wants it to.
pub async fn may_close(window: &Window) -> bool {
    let Some(question) = question(window) else {
        return true;
    };
    let (answer, answered) = tokio::sync::oneshot::channel();
    ask(window, question, move |close| {
        let _ = answer.send(close);
    });
    // Another question that is still open drops this one unanswered.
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

/// Asks `question` unless one is open already.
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

/// Another document has nothing of what the one before it was doing.
pub fn on_page_load(window: &WebviewWindow) {
    window.state::<CloseGuard>().set(None);
}
