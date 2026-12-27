//! Localized strings displayed directly by the native host (e.g., taskbar buttons and tray menu).
//! Uses the language of the most recently opened account, falling back to the OS language.
//! Source strings are maintained alongside the web app in `apps/web/src/lib/i18n/native-words.ts`.

use std::sync::{
    LazyLock,
    atomic::{AtomicUsize, Ordering},
};

use serde::Deserialize;

include!(concat!(env!("OUT_DIR"), "/languages.rs"));

/// Fallback locale when none of the device's preferred languages are supported.
const DEFAULT: &str = "en";

/// Compiled Lingui message with no interpolation placeholders.
#[derive(Deserialize)]
struct Text([String; 1]);

impl std::ops::Deref for Text {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0[0]
    }
}

macro_rules! words {
    ($($(#[$note:meta])* $name:ident),* $(,)?) => {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Texts {
            $($name: Text,)*
        }

        pub struct Words {
            texts: Texts,
        }

        impl Words {
            $($(#[$note])* pub fn $name(&self) -> &str {
                &self.texts.$name
            })*
        }
    };
}

words! {
    open,
    previous,
    next,
    play,
    pause,
    quit,
    /// Title and body shown once when the window first minimizes to the system tray.
    hidden_title,
    hidden_text,
}

static WORDS: LazyLock<Vec<Words>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Catalog {
        messages: Texts,
    }

    LANGUAGES
        .iter()
        .map(|(language, catalog)| {
            let Catalog { messages: texts } = serde_json::from_str(catalog)
                .unwrap_or_else(|error| panic!("the words in {language} must be whole: {error}"));
            Words { texts }
        })
        .collect()
});

/// Index into `LANGUAGES` for the active locale, or `usize::MAX` if not yet initialized.
static CURRENT: AtomicUsize = AtomicUsize::new(usize::MAX);

/// Updates the active host locale from an account language tag; returns `true` if the locale changed.
pub fn set(tag: &str) -> bool {
    let language = supported(tag).unwrap_or_else(of_device);
    CURRENT.swap(language, Ordering::Relaxed) != language
}

/// Returns the localized string catalog for the active locale (defaulting to the device locale).
pub fn words() -> &'static Words {
    let mut language = CURRENT.load(Ordering::Relaxed);
    if language == usize::MAX {
        language = of_device();
        CURRENT.store(language, Ordering::Relaxed);
    }
    &WORDS[language]
}

fn of_device() -> usize {
    first_supported(&crate::device_languages::get())
}

/// Returns the index of the first supported language in `preferred`, falling back to `DEFAULT`.
fn first_supported(preferred: &[String]) -> usize {
    preferred
        .iter()
        .find_map(|tag| supported(tag))
        .or_else(|| supported(DEFAULT))
        .expect("the default language is there")
}

/// Resolves a BCP 47 tag (e.g., `ja-JP`) to its index in `LANGUAGES` if supported.
fn supported(tag: &str) -> Option<usize> {
    let name = tag.trim().split(['-', '_']).next()?;
    LANGUAGES
        .iter()
        .position(|(language, _)| language.eq_ignore_ascii_case(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_a_language_by_its_tag() {
        let name = |tag| supported(tag).map(|language| LANGUAGES[language].0);
        assert_eq!(name("ja"), Some("ja"));
        assert_eq!(name("ja-JP"), Some("ja"));
        assert_eq!(name("EN_us"), Some("en"));
        assert_eq!(name("fr-FR"), None);
        assert_eq!(name(""), None);
    }

    #[test]
    fn speaks_the_first_language_of_the_device_that_it_can_or_english() {
        let first = |tags: &[&str]| {
            let preferred: Vec<String> = tags.iter().map(ToString::to_string).collect();
            LANGUAGES[first_supported(&preferred)].0
        };
        assert_eq!(first(&["fr-FR", "ja-JP", "en-US"]), "ja");
        assert_eq!(first(&["en-GB", "ja-JP"]), "en");
        assert_eq!(first(&["fr-FR"]), "en");
        assert_eq!(first(&[]), "en");
    }

    #[test]
    fn has_all_words_in_every_language() {
        assert!(LANGUAGES.len() >= 2);
        assert_eq!(WORDS.len(), LANGUAGES.len());
        for words in WORDS.iter() {
            // Windows `NOTIFYICONDATAW` balloon title/text buffer limits (excluding NUL terminator).
            assert!(words.hidden_title().encode_utf16().count() < 64);
            assert!(words.hidden_text().encode_utf16().count() < 256);
        }
    }

    #[test]
    fn refuses_words_that_are_missing_or_need_values() {
        let texts = |json: &str| serde_json::from_str::<Texts>(json).is_ok();
        assert!(!texts(r#"{ "open": ["Open"] }"#));
        assert!(serde_json::from_str::<Text>(r#"["Open"]"#).is_ok());
        assert!(serde_json::from_str::<Text>(r#"["Open ", ["name"]]"#).is_err());
    }
}
