//! The language of what the host itself shows, such as the buttons of the taskbar: that of the
//! account whose page was open last.

use std::sync::atomic::{AtomicBool, Ordering};

static JAPANESE: AtomicBool = AtomicBool::new(false);

/// Takes a language, and answers whether it is another one than before.
pub fn set(locale: &str) -> bool {
    let japanese = locale.starts_with("ja");
    JAPANESE.swap(japanese, Ordering::Relaxed) != japanese
}

pub fn is_japanese() -> bool {
    JAPANESE.load(Ordering::Relaxed)
}
