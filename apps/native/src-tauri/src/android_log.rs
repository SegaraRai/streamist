//! Android drops the process's stderr, so a panic would otherwise abort without a message.

use std::{
    ffi::{CString, c_char, c_int},
    sync::Once,
};

const ANDROID_LOG_FATAL: c_int = 7;

#[link(name = "log")]
unsafe extern "C" {
    fn __android_log_write(priority: c_int, tag: *const c_char, text: *const c_char) -> c_int;
}

/// Writes each panic message to logcat under the `streamist` tag before the default hook runs.
pub fn install_panic_hook() {
    static INSTALLED: Once = Once::new();
    INSTALLED.call_once(install);
}

fn install() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let text = CString::new(info.to_string().replace('\0', "\\0")).unwrap_or_default();
        // SAFETY: both pointers are valid NUL-terminated strings for the duration of the call.
        unsafe { __android_log_write(ANDROID_LOG_FATAL, c"streamist".as_ptr(), text.as_ptr()) };
        previous(info);
    }));
}
