//! The tables of kanji, which `packages/core` reads from the same files.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use crate::chars::is_han;

/// Reads a JSON file of `packages/core/src/search/ja`, whose README explains each.
macro_rules! data {
    ($file:literal) => {
        serde_json::from_str(include_str!(concat!(
            "../../../../packages/core/src/search/ja/",
            $file
        )))
        .expect(concat!($file, " must deserialize to expected type"))
    };
}

/// String-to-string lookup map used by most table files.
type Texts = HashMap<&'static str, &'static str>;

static COMMON: LazyLock<HashMap<char, char>> = LazyLock::new(|| {
    let variants: Texts = data!("generated/kanji-variants.json");
    let more: Texts = data!("more-kanji-variants.json");
    let mut common = HashMap::new();
    for (kanji, others) in variants.into_iter().chain(more) {
        if let Some(kanji) = kanji.chars().next() {
            common.extend(others.chars().map(|other| (other, kanji)));
        }
    }
    common
});

/// Turns a variant of a kanji into its common form.
pub fn fold_kanji(character: char) -> char {
    if is_han(character) {
        COMMON.get(&character).copied().unwrap_or(character)
    } else {
        character
    }
}

/// A word that is not read as its kanji are.
pub struct Word {
    pub word: &'static str,
    pub readings: Vec<&'static str>,
}

pub struct Readings {
    pub kanji: HashMap<char, Vec<&'static str>>,
    /// By their first character.
    pub words: HashMap<char, Vec<Word>>,
}

pub static READINGS: LazyLock<Readings> = LazyLock::new(|| {
    let by_reading: Texts = data!("generated/kanji-by-reading.json");
    let more: Texts = data!("more-kanji-by-reading.json");
    let mut kanji: HashMap<char, Vec<&'static str>> = HashMap::new();
    for (reading, characters) in by_reading.into_iter().chain(more) {
        let characters: HashSet<_> = characters.chars().map(fold_kanji).collect();
        for character in characters {
            kanji.entry(character).or_default().push(reading);
        }
    }
    let word_readings: HashMap<&'static str, Vec<&'static str>> = data!("word-readings.json");
    let mut words: HashMap<char, Vec<Word>> = HashMap::new();
    for (word, readings) in word_readings {
        if let Some(first) = word.chars().next() {
            words
                .entry(first)
                .or_default()
                .push(Word { word, readings });
        }
    }
    Readings { kanji, words }
});
