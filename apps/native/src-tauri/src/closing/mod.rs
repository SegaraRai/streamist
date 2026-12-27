//! Controls app close behavior: swiping away from recents on Android or closing the window on
//! Windows, including optional background playback (via the system tray on Windows).

mod behavior;
pub mod commands;
pub mod guard;
#[cfg(target_os = "windows")]
pub mod tray;

pub use behavior::Closing;
