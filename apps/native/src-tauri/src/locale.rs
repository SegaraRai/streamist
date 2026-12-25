//! The words that the host shows by itself, such as the buttons of the taskbar, and their language:
//! that of the account whose page was open last, or that of Windows. They are translated beside
//! those of the pages, in `apps/web/src/lib/i18n/native-words.ts`.

use std::sync::{
    LazyLock,
    atomic::{AtomicUsize, Ordering},
};

use serde::Deserialize;

include!(concat!(env!("OUT_DIR"), "/languages.rs"));

/// The language of a device whose preferences Streamist does not speak.
const DEFAULT: &str = "en";

/// A whole text, as Lingui compiles one that has no values to fill in.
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
    /// The entry of a menu, which cannot tell whether the player plays.
    toggle,
    quit,
    /// Said once, when the window first goes to the notification area.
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

/// Which of `LANGUAGES` it is, or that nothing said so yet.
static CURRENT: AtomicUsize = AtomicUsize::new(usize::MAX);

/// Takes the language of an account, and answers whether it is another one than before.
pub fn set(tag: &str) -> bool {
    let language = supported(tag).unwrap_or_else(of_device);
    CURRENT.swap(language, Ordering::Relaxed) != language
}

/// The words in the language now, which is that of the device before anybody signed in.
pub fn words() -> &'static Words {
    let mut language = CURRENT.load(Ordering::Relaxed);
    if language == usize::MAX {
        language = of_device();
        CURRENT.store(language, Ordering::Relaxed);
    }
    &WORDS[language]
}

fn of_device() -> usize {
    use windows::System::UserProfile::GlobalizationPreferences;

    let preferred: Vec<String> = GlobalizationPreferences::Languages()
        .map(|tags| tags.into_iter().map(|tag| tag.to_string()).collect())
        .unwrap_or_default();
    first_supported(&preferred)
}

/// The first language that Streamist speaks, of those the user chose, most preferred first.
fn first_supported(preferred: &[String]) -> usize {
    preferred
        .iter()
        .find_map(|tag| supported(tag))
        .or_else(|| supported(DEFAULT))
        .expect("the default language is there")
}

/// The language that a tag such as `ja-JP` names, if Streamist speaks it.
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
            // What the balloon of an icon has room for, which ends with a zero.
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
