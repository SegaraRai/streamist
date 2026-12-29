use std::ffi::{CString, c_char, c_int};

use log::Level;

#[link(name = "log")]
unsafe extern "C" {
    fn __android_log_write(priority: c_int, tag: *const c_char, text: *const c_char) -> c_int;
}

/// Writes `text` to logcat under the `streamist` tag. Stderr is no substitute: Tauri forwards it
/// only once a window has opened, which the media service does without, and loses what was written
/// just before an abort.
pub(super) fn write(level: Level, text: &str) {
    // `android_LogPriority` in `android/log.h`.
    let priority = match level {
        Level::Trace => 2,
        Level::Debug => 3,
        Level::Info => 4,
        Level::Warn => 5,
        Level::Error => 6,
    };
    let text = CString::new(text.replace('\0', "\\0")).unwrap_or_default();
    // SAFETY: both pointers are valid NUL-terminated strings for the duration of the call.
    unsafe { __android_log_write(priority, c"streamist".as_ptr(), text.as_ptr()) };
}
