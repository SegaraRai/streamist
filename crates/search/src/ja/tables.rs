//! The tables of `packages/core`, taken out of its sources, so that there is one copy to maintain.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use crate::chars::is_han;

const VARIANTS: &str =
    include_str!("../../../../packages/core/src/search/ja/generated/kanji-variants.ts");
const MORE_VARIANTS: &str = include_str!("../../../../packages/core/src/search/ja/variants.ts");
const BY_READING: &str =
    include_str!("../../../../packages/core/src/search/ja/generated/kanji-by-reading.ts");
const MORE_READINGS: &str =
    include_str!("../../../../packages/core/src/search/ja/kanji-readings.ts");

/// The lines of a template literal without escapes or placeholders: `const NAME = \`…\`;`.
fn table(source: &'static str, name: &str) -> impl Iterator<Item = &'static str> {
    let start = format!("const {name} = `");
    let rest = source
        .split_once(&start)
        .unwrap_or_else(|| panic!("{name} is not where it was"))
        .1;
    let text = rest.split_once("`;").map_or(rest, |(text, _)| text);
    text.lines().filter(|line| !line.is_empty())
}

static COMMON: LazyLock<HashMap<char, char>> = LazyLock::new(|| {
    let mut common = HashMap::new();
    for line in table(VARIANTS, "KANJI_VARIANTS").chain(table(MORE_VARIANTS, "MORE_VARIANTS")) {
        let mut forms = line.chars();
        if let Some(kanji) = forms.next() {
            common.extend(forms.map(|other| (other, kanji)));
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
    let mut kanji: HashMap<char, Vec<&'static str>> = HashMap::new();
    for line in table(BY_READING, "KANJI_BY_READING").chain(table(MORE_READINGS, "MORE_BY_READING"))
    {
        let end = line
            .find(|each| !matches!(each, 'ぁ'..='ゖ' | 'ー'))
            .unwrap_or(line.len());
        let (reading, characters) = line.split_at(end);
        let mut seen = HashSet::new();
        for character in characters.chars().map(fold_kanji) {
            if seen.insert(character) {
                kanji.entry(character).or_default().push(reading);
            }
        }
    }
    let mut words: HashMap<char, Vec<Word>> = HashMap::new();
    for line in table(MORE_READINGS, "WORD_READINGS") {
        let mut parts = line.split(' ');
        if let Some(word) = parts.next()
            && let Some(first) = word.chars().next()
        {
            words.entry(first).or_default().push(Word {
                word,
                readings: parts.collect(),
            });
        }
    }
    Readings { kanji, words }
});
