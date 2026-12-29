use std::collections::{BTreeSet, HashMap};

use crate::{
    chars::{is_letter, is_space, is_spaced, utf16_len},
    fold::{fold_text, letters_of},
    ja::{ReadingMatcher, can_be_reading},
};

/// Match quality rank, ordered from strongest to weakest.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum MatchRank {
    /// Direct substring match.
    Written = 1,
    /// Substring match ignoring spaces and punctuation.
    Letters = 2,
    /// All query words appear in the text, in any order.
    Words = 3,
    /// Matches via Japanese kanji reading.
    Read = 4,
}

/// One searched text of an item, such as its title.
#[derive(Clone, Copy, Debug)]
pub struct SearchText<'a> {
    pub folded: &'a str,
    /// The same without spaces and punctuation.
    pub letters: &'a str,
}

/// Whether `letters` may match texts with kanji that do not contain them.
#[must_use]
pub fn can_be_read(letters: &str) -> bool {
    can_be_reading(letters)
}

fn reading(letters: &str) -> Option<ReadingMatcher> {
    can_be_reading(letters).then(|| ReadingMatcher::new(letters))
}

struct Word {
    letters: String,
    starts_spaced: bool,
    reading: Option<ReadingMatcher>,
    known: HashMap<String, Option<MatchRank>>,
}

impl Word {
    /// Whether the letters are in the text with nothing but punctuation between, and, in scripts with
    /// spaces, begin a word: "7" does not find "17".
    fn is_in(&self, folded: &str) -> bool {
        let mut before = None;
        for (start, character) in folded.char_indices() {
            let starts = !self.starts_spaced || !before.is_some_and(is_spaced);
            before = Some(character);
            if !starts {
                continue;
            }
            let mut wanted = self.letters.chars();
            let mut next = wanted.next();
            for (position, each) in folded[start..].chars().enumerate() {
                if Some(each) == next {
                    next = wanted.next();
                    if next.is_none() {
                        return true;
                    }
                } else if position == 0 || is_letter(each) {
                    break;
                }
            }
        }
        false
    }

    fn rank(&mut self, text: SearchText<'_>) -> Option<MatchRank> {
        if let Some(rank) = self.known.get(text.folded) {
            return *rank;
        }
        let rank = if text.letters.contains(&self.letters) && self.is_in(text.folded) {
            Some(MatchRank::Words)
        } else if let Some(reading) = &mut self.reading
            && reading.matches(text.letters)
        {
            Some(MatchRank::Read)
        } else {
            None
        };
        self.known.insert(text.folded.to_owned(), rank);
        rank
    }
}

/// Ranks items against a query, matching `textMatcher` in `packages/core`. Caches per-text results
/// because artist and album names repeat across a library.
pub struct TextMatcher {
    needle: String,
    letters: String,
    several_letters: bool,
    reading: Option<ReadingMatcher>,
    words: Vec<Word>,
    known: HashMap<String, Option<MatchRank>>,
}

impl TextMatcher {
    #[must_use]
    pub fn new(query: &str) -> Self {
        let needle = fold_text(query).trim_matches(is_space).to_owned();
        let letters = letters_of(&needle);
        let mut parts: Vec<String> = needle.split(is_space).map(str::to_owned).collect();
        parts.retain(|part| !part.is_empty());
        let words = if parts.len() > 1 {
            // Punctuation alone, such as a dash between artist and title, is no word.
            let mut seen = BTreeSet::new();
            parts
                .iter()
                .map(|part| letters_of(part))
                .filter(|letters| !letters.is_empty() && seen.insert(letters.clone()))
                .map(|letters| Word {
                    starts_spaced: letters.chars().next().is_some_and(is_spaced),
                    reading: reading(&letters),
                    letters,
                    known: HashMap::new(),
                })
                .collect()
        } else {
            Vec::new()
        };
        Self {
            several_letters: utf16_len(&letters) > 1,
            reading: reading(&letters),
            needle,
            letters,
            words,
            known: HashMap::new(),
        }
    }

    /// The folded query, without spaces around it.
    #[must_use]
    pub fn needle(&self) -> &str {
        &self.needle
    }

    fn phrase_in(&mut self, text: SearchText<'_>) -> Option<MatchRank> {
        if let Some(rank) = self.known.get(text.folded) {
            return *rank;
        }
        let rank = if text.folded.contains(&self.needle) {
            Some(MatchRank::Written)
        } else if self.several_letters && text.letters.contains(&self.letters) {
            Some(MatchRank::Letters)
        } else if let Some(reading) = &mut self.reading
            && reading.matches(text.letters)
        {
            Some(MatchRank::Read)
        } else {
            None
        };
        self.known.insert(text.folded.to_owned(), rank);
        rank
    }

    /// Ranks an item across its individual searchable texts and their space-joined concatenation (`together`),
    /// allowing queries that span adjacent fields.
    pub fn rank(&mut self, each: &[SearchText<'_>], together: &str) -> Option<MatchRank> {
        if together.contains(&self.needle) {
            return Some(MatchRank::Written);
        }
        let phrase = each.iter().filter_map(|&text| self.phrase_in(text)).min();
        if phrase.is_some_and(|rank| rank < MatchRank::Words) || self.words.is_empty() {
            return phrase;
        }
        let mut rank = MatchRank::Words;
        for word in &mut self.words {
            match each.iter().filter_map(|&text| word.rank(text)).min() {
                None => {
                    return phrase;
                }
                Some(found) => {
                    rank = rank.max(found);
                }
            }
        }
        Some(rank)
    }
}
