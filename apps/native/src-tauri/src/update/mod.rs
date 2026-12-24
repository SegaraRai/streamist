//! Updates the app from the releases of the Streamist repository, when the user asks for it. Each
//! platform has the same functions: `find` a newer version, `prepare`, `download` it and `install` it.

pub mod commands;
#[cfg(any(target_os = "android", test))]
mod manifest;

#[cfg(target_os = "android")]
#[path = "android.rs"]
mod platform;
#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod platform;

pub use platform::init;

/// Only the production profile names where its releases are.
pub fn is_supported(config: &tauri::Config) -> bool {
    config.plugins.0.contains_key("updater")
}
