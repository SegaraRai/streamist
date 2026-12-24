//! What the app keeps and does whether or not it has a window: the accounts, the saved music and
//! the media store.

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
    /// The API of every account's server, for the JavaScript that this process runs.
    pub api: Router,
}

/// Opens the backend, unless the process has it already. On Android the media service may need it
/// before the window, or without one. There is only ever one: a refresh token works once, so two
/// that renew it on their own would end the sign-in.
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
