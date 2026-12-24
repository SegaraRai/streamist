//! Native playback: Windows plays through its media player and system media controls, and
//! Android through the Kotlin media service of the playback plugin.

#[cfg(target_os = "android")]
mod android;
#[cfg(any(target_os = "windows", test))]
mod artwork;
mod commands;
mod manager;
#[cfg(target_os = "android")]
mod media_files;
mod model;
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
mod windows_player;

pub use manager::PlaybackManager;
#[cfg(target_os = "android")]
pub use media_files::provide as provide_media_files;
pub use model::{ComingMedia, NextMedia, PlaybackError, PlaybackMedia, PlaybackSnapshot};
pub use session::library_changed;
#[cfg(target_os = "windows")]
pub use taskbar::{install_windows_media_controls, install_windows_taskbar_controls};
