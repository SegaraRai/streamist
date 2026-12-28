use icu_normalizer::ComposingNormalizerBorrowed;

use crate::chars::is_space;

fn compatible(name: &str) -> String {
    ComposingNormalizerBorrowed::new_nfkc()
        .normalize(name)
        .into_owned()
}

/// `tagNameKey` of `packages/core`: tags with the same key are the same.
#[must_use]
pub fn tag_name_key(name: &str) -> String {
    compatible(name).trim_matches(is_space).to_lowercase()
}

/// `artistNameKey` of `packages/core`: artists with the same key may be the same.
#[must_use]
pub fn artist_name_key(name: &str) -> String {
    compatible(name)
        .split(is_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}
