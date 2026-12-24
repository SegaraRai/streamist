use serde::Serialize;
use tauri::{AppHandle, State};

use super::Closing;

/// The choice, for the settings: what is closed on this platform, and whether the app stays then.
#[derive(Serialize)]
pub struct Choice {
    what: &'static str,
    stays: bool,
}

#[tauri::command]
pub fn closing(closing: State<'_, Closing>) -> Choice {
    let what = if cfg!(target_os = "android") {
        "app"
    } else {
        "window"
    };
    Choice {
        what,
        stays: closing.stays(),
    }
}

#[tauri::command]
pub fn closing_set(app: AppHandle, closing: State<'_, Closing>, stays: bool) -> Result<(), String> {
    closing
        .set_stays(stays)
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "windows")]
    super::tray::show(&app, stays).map_err(|error| error.to_string())?;
    let _ = app;
    Ok(())
}
