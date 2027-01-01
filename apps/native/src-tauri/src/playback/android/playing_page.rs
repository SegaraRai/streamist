//! Opens the album of the playing track after a tap on the media notification (`PlayingPage.kt`).

use std::sync::Mutex;

use jni::{
    Env, EnvUnowned,
    errors::ThrowRuntimeExAndDefault,
    objects::{JClass, JString},
};
use tauri::State;

use crate::auth::accounts::{Accounts, OWNER_PROFILE};

use super::host;

/// Path the user asked for. Taken once, either by the splash screen of a new window or by the page
/// that is already open.
static ASKED: Mutex<Option<String>> = Mutex::new(None);

/// Takes the path of the page to open, unless its account has signed out.
pub fn take(accounts: &Accounts) -> Option<String> {
    let path = ASKED.lock().expect("no holder panics").take()?;
    let account = path.strip_prefix("/a/")?.split('/').next()?;
    accounts.scope(account, OWNER_PROFILE).ok()?;
    Some(path)
}

#[tauri::command]
pub fn playing_page(accounts: State<'_, Accounts>) -> Option<String> {
    take(&accounts)
}

/// Keeps the path for whichever page takes it. May run before the host has started.
#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_PlaybackHost_openPage<'local>(
    mut env: EnvUnowned<'local>,
    _: JClass<'local>,
    path: JString<'local>,
) {
    let open = |env: &mut Env<'local>| -> jni::errors::Result<()> {
        let path = path.try_to_string(env)?;
        *ASKED.lock().expect("no holder panics") = Some(path);
        host::tell_pages("playback://open-page");
        Ok(())
    };
    env.with_env(open).resolve::<ThrowRuntimeExAndDefault>();
}
