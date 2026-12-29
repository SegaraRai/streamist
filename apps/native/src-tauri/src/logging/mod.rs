//! Keeps the messages of `log` where an installed app can be asked about them later: a file on
//! Windows, where a GUI app has no stderr, and logcat on Android.

#[cfg(target_os = "android")]
mod android;
#[cfg(any(target_os = "windows", test))]
mod file;
mod logger;

pub use logger::{console, install};
