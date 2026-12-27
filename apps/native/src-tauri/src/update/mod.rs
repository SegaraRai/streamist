//! User-initiated app updates from GitHub releases. Each platform module implements `find`,
//! `prepare`, `download`, and `install`.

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

/// Returns `true` if the build config includes the updater plugin (production builds only).
pub fn is_supported(config: &tauri::Config) -> bool {
    config.plugins.0.contains_key("updater")
}
