use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};

use crate::{
    chars::{is_accented_script, is_letter, is_mark},
    ja,
};

/// Drops marks on Latin and Greek letters; in other scripts they change the character itself.
fn fold_accents(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    let mut dropping = false;
    for character in DecomposingNormalizerBorrowed::new_nfd().normalize_iter(text.chars()) {
        if is_mark(character) {
            if !dropping {
                plain.push(character);
            }
        } else {
            dropping = is_accented_script(character);
            plain.push(character);
        }
    }
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(&plain)
        .into_owned()
}

/// Folds width, case, Latin and Greek accents, kana and variants of kanji.
#[must_use]
pub fn fold_text(text: &str) -> String {
    let lower = if text.is_ascii() {
        return text.to_ascii_lowercase();
    } else {
        ComposingNormalizerBorrowed::new_nfkc()
            .normalize(text)
            .to_lowercase()
    };
    let plain = if lower.is_ascii() {
        lower
    } else {
        fold_accents(&lower)
    };
    plain
        .chars()
        .map(|character| ja::fold_kanji(ja::fold_kana(character)))
        .collect()
}

/// Folded text without spaces, punctuation and symbols.
#[must_use]
pub fn letters_of(folded: &str) -> String {
    folded.chars().filter(|&each| is_letter(each)).collect()
}
