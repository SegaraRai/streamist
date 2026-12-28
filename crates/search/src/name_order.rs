use std::fmt::Write;

use icu_normalizer::ComposingNormalizerBorrowed;

use crate::chars::is_space;

/// A key whose plain order is that of names: width, case and kana do not matter, and numbers go by
/// their value. `nameSortKey` of `packages/core` explains the characters between.
#[must_use]
pub fn name_sort_key(name: &str) -> String {
    let folded: String = ComposingNormalizerBorrowed::new_nfkc()
        .normalize(name)
        .to_lowercase()
        .chars()
        .map(|character| match character {
            'ぁ'..='ゖ' => char::from_u32(u32::from(character) + 0x60).unwrap_or(character),
            _ => character,
        })
        .collect();
    let mut rest = folded.trim_matches(is_space);
    let mut key = String::with_capacity(rest.len() + 8);
    while let Some(first) = rest.chars().next() {
        let number = first.is_ascii_digit();
        let end = rest
            .find(|each: char| each.is_ascii_digit() != number)
            .unwrap_or(rest.len());
        let (run, after) = rest.split_at(end);
        if number {
            let digits = run.trim_start_matches('0');
            let digits = if digits.is_empty() { "0" } else { digits };
            // Writing to a string does not fail.
            let _ = write!(key, "\u{2}{:04}{digits}", digits.len());
        } else {
            key.push('\u{3}');
            key.push_str(run);
            key.push('\u{1}');
        }
        rest = after;
    }
    key
}
