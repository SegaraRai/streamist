//! What happens when the user closes the app: on Android by swiping it away from the recent apps, on
//! Windows by closing the window. Music may play on, on Windows from the notification area.

mod behavior;
pub mod commands;
pub mod guard;
#[cfg(target_os = "windows")]
pub mod tray;

pub use behavior::Closing;
