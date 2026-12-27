//! Headless application backend shared across windowed and background execution: accounts,
//! offline storage, and the media store.

use std::{path::Path, sync::Mutex};

use axum::Router;

use crate::{
    auth::accounts::Accounts,
    closing::Closing,
    media_store::{self, MediaStore},
    offline::{self, Offline},
    profile::NativeProfile,
    web,
};

#[derive(Clone)]
pub struct Backend {
    pub accounts: Accounts,
    pub offline: Offline,
    pub media: MediaStore,
    pub closing: Closing,
    /// In-process API router for all signed-in accounts, used by embedded JavaScript runtimes.
    pub api: Router,
}

/// Initializes or returns the singleton backend for this process. On Android, the media service
/// may start before or without a window. A single instance is required because refresh tokens are
/// single-use; concurrent independent renewals would invalidate the session.
pub fn open(config: &tauri::Config, data: &Path, cache: &Path) -> Result<Backend, String> {
    static BACKEND: Mutex<Option<Backend>> = Mutex::new(None);

    let mut backend = BACKEND.lock().map_err(|error| error.to_string())?;
    if let Some(backend) = &*backend {
        return Ok(backend.clone());
    }
    let profile = NativeProfile::from_tauri(config)
        .map_err(|error| format!("invalid native profile: {error}"))?;
    let accounts = Accounts::open(profile, data.to_owned())
        .map_err(|error| format!("native authentication is unavailable: {error}"))?;
    let offline = offline::start(data, accounts.clone())
        .map_err(|error| format!("offline storage is unavailable: {error}"))?;
    let media = media_store::start(cache.join("media"), accounts.clone(), offline.clone())
        .map_err(|error| format!("media storage is unavailable: {error}"))?;
    let opened = Backend {
        api: web::api(accounts.clone(), offline.clone(), media.clone()),
        accounts,
        offline,
        media,
        closing: Closing::open(data),
    };
    *backend = Some(opened.clone());
    Ok(opened)
}
