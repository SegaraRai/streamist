//! Android playback integration backed by the Kotlin media service
//! (`crates/tauri-plugin-streamist-playback`). Because Android can run and restart the service
//! without an active window, this module avoids depending on a Tauri window or window-bound plugins.

mod host;
mod media_files;
pub mod playing_page;
mod service;

pub use host::start_with_window;

// Retain crate dependency so Tauri bundles the Kotlin media service into the Android app.
use tauri_plugin_streamist_playback as _;
