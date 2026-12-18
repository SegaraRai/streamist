//! Native playback: Windows plays through its media player and system media controls, and
//! Android through the Kotlin media service of the playback plugin.

#[cfg(target_os = "android")]
mod android;
#[cfg(any(target_os = "windows", test))]
mod artwork;
pub mod commands;
mod manager;
mod model;
#[cfg(target_os = "windows")]
mod taskbar;
#[cfg(not(any(target_os = "windows", target_os = "android")))]
mod unsupported;
#[cfg(target_os = "windows")]
mod windows_media_stream;
#[cfg(target_os = "windows")]
mod windows_player;

pub use manager::PlaybackManager;
pub use model::{PlaybackMedia, PlaybackSnapshot};
#[cfg(target_os = "windows")]
pub use taskbar::{install_windows_media_controls, install_windows_taskbar_controls};
#[cfg(not(target_os = "windows"))]
pub use unsupported::{install_windows_media_controls, install_windows_taskbar_controls};

pub(crate) use model::PlaybackError;
