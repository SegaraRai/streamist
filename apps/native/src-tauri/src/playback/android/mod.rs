//! Playback on Android, where a media service written in Kotlin plays
//! (`crates/tauri-plugin-streamist-playback`). The service goes on without a window, and Android
//! may start it without one, so nothing here needs a window or Tauri's plugins, which do.

mod host;
mod media_files;
mod service;

pub use host::start_with_window;
// It has no Rust of its own: it is here for Tauri to build the service into the app.
use tauri_plugin_streamist_playback as _;
