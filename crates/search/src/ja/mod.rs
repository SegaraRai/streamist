//! Japanese: kana, variants of kanji, and searching for kanji by their readings.

mod reading;
mod tables;

pub use reading::{ReadingMatcher, can_be_reading};
pub use tables::fold_kanji;

/// Turns katakana into hiragana.
pub fn fold_kana(character: char) -> char {
    match character {
        'ァ'..='ヶ' => char::from_u32(u32::from(character) - 0x60).unwrap_or(character),
        _ => character,
    }
}
