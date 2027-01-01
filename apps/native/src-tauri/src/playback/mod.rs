//! Native playback: Windows plays through its media player and system media controls, and
//! Android through a media service written in Kotlin.

#[cfg(target_os = "android")]
mod android;
#[cfg(any(target_os = "windows", test))]
mod artwork;
#[cfg(not(target_os = "android"))]
mod commands;
#[cfg(not(target_os = "android"))]
mod manager;
mod model;
#[cfg(target_os = "windows")]
mod remote_controls;
mod requests;
pub mod session;
#[cfg(target_os = "windows")]
mod system_controls;
#[cfg(target_os = "windows")]
mod taskbar;
#[cfg(not(any(target_os = "windows", target_os = "android")))]
mod unsupported;
#[cfg(target_os = "windows")]
mod windows_media_stream;
#[cfg(target_os = "windows")]
mod windows_output;
#[cfg(target_os = "windows")]
mod windows_player;

#[cfg(target_os = "android")]
pub use android::{playing_page, start_with_window};
#[cfg(not(target_os = "android"))]
pub use manager::PlaybackManager;
#[cfg(not(target_os = "android"))]
pub use model::PlaybackSnapshot;
pub use model::{ComingMedia, NextMedia, PlaybackError, PlaybackMedia};
pub use session::library_changed;
#[cfg(target_os = "windows")]
pub use system_controls::controls;
#[cfg(target_os = "windows")]
pub use taskbar::{install_windows_media_controls, install_windows_taskbar_controls};
