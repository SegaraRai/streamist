use std::collections::HashMap;

use super::tables::{READINGS, Word};
use crate::chars::{is_han, utf16_len};

/// How the first kana of a reading can be voiced within a word, as 花 is in 火花.
fn voiced(kana: char) -> &'static [char] {
    match kana {
        'か' => &['が'],
        'き' => &['ぎ'],
        'く' => &['ぐ'],
        'け' => &['げ'],
        'こ' => &['ご'],
        'さ' => &['ざ'],
        'し' => &['じ'],
        'す' => &['ず'],
        'せ' => &['ぜ'],
        'そ' => &['ぞ'],
        'た' => &['だ'],
        'ち' => &['ぢ', 'じ'],
        'つ' => &['づ', 'ず'],
        'て' => &['で'],
        'と' => &['ど'],
        'は' => &['ば', 'ぱ'],
        'ひ' => &['び', 'ぴ'],
        'ふ' => &['ぶ', 'ぷ'],
        'へ' => &['べ', 'ぺ'],
        'ほ' => &['ぼ', 'ぽ'],
        _ => &[],
    }
}

/// How the small kana in names such as 霧ヶ峰 are read.
fn counter(character: char) -> &'static [&'static str] {
    match character {
        'ゕ' | 'ゖ' => &["か", "が", "こ"],
        _ => &[],
    }
}

/// How a reading can sound within a word.
fn sounds_of(reading: &str, first: bool, sounds: &mut Vec<String>) {
    let mut add = |sound: String| {
        // The end of a reading may be contracted, as 学 is in 学校.
        if sound.chars().nth(1).is_some() && sound.ends_with(['き', 'く', 'ち', 'つ']) {
            let mut contracted = sound.clone();
            contracted.pop();
            contracted.push('っ');
            sounds.push(contracted);
        }
        sounds.push(sound);
    };
    add(reading.to_owned());
    let mut rest = reading.chars();
    if !first && let Some(kana) = rest.next() {
        for voice in voiced(kana) {
            add(format!("{voice}{}", rest.as_str()));
        }
    }
}

/// Returns `true` if `letters` should be matched against kanji readings; a single kana matches too many kanji.
pub fn can_be_reading(letters: &str) -> bool {
    utf16_len(letters) > 1 && letters.chars().any(|each| matches!(each, 'ぁ'..='ゖ'))
}

/// A byte-offset span within the query matched by a character or word reading.
type Step = (usize, usize);

#[derive(Default)]
struct Steps {
    characters: HashMap<(char, bool), Vec<Step>>,
    words: HashMap<(&'static str, bool), Vec<Step>>,
}

/// Matches texts containing a substring whose reading matches or starts with the query.
pub struct ReadingMatcher {
    query: String,
    /// Cached reading steps, since libraries repeat the same characters frequently.
    known: Steps,
}

impl ReadingMatcher {
    pub fn new(query: &str) -> Self {
        Self {
            query: query.to_owned(),
            known: Steps::default(),
        }
    }

    pub fn matches(&mut self, letters: &str) -> bool {
        if !letters.chars().any(is_han) {
            return false;
        }
        let Self { query, known } = self;
        let characters: Vec<(usize, char)> = letters.char_indices().collect();
        // Query byte offsets reachable at each character position.
        let mut reached: Vec<Vec<usize>> = vec![Vec::new(); characters.len() + 1];
        for (index, &(start, character)) in characters.iter().enumerate() {
            let first = index == 0;
            let steps = character_steps(query, &mut known.characters, character, first);
            if follow(query, &mut reached, steps, index, index + 1) {
                return true;
            }
            if character == '々' && !first {
                let previous = characters[index - 1].1;
                let steps = character_steps(query, &mut known.characters, previous, false);
                if follow(query, &mut reached, steps, index, index + 1) {
                    return true;
                }
            }
            for word in READINGS.words.get(&character).into_iter().flatten() {
                if letters[start..].starts_with(word.word) {
                    let steps = word_steps(query, &mut known.words, word, first);
                    let end = index + word.word.chars().count();
                    if follow(query, &mut reached, steps, index, end) {
                        return true;
                    }
                }
            }
        }
        false
    }
}

/// Advances matching from character index `from` to `to`; returns `true` if the entire query is matched.
fn follow(query: &str, reached: &mut [Vec<usize>], steps: &[Step], from: usize, to: usize) -> bool {
    for &(start, end) in steps {
        if start != 0 && !reached[from].contains(&start) {
            continue;
        }
        if end == query.len() {
            return true;
        }
        if !reached[to].contains(&end) {
            reached[to].push(end);
        }
    }
    false
}

fn steps_of(query: &str, sounds: &[String]) -> Vec<Step> {
    let mut steps = Vec::new();
    for sound in sounds {
        for (from, _) in query.char_indices() {
            let rest = &query[from..];
            let step = if rest.starts_with(sound.as_str()) {
                (from, from + sound.len())
            } else if sound.starts_with(rest) {
                // The query may end within a reading while it is typed.
                (from, query.len())
            } else {
                continue;
            };
            if !steps.contains(&step) {
                steps.push(step);
            }
        }
    }
    steps
}

fn character_steps<'a>(
    query: &str,
    known: &'a mut HashMap<(char, bool), Vec<Step>>,
    character: char,
    first: bool,
) -> &'a [Step] {
    known.entry((character, first)).or_insert_with(|| {
        let mut sounds = vec![character.to_string()];
        sounds.extend(counter(character).iter().map(|&sound| sound.to_owned()));
        for reading in READINGS.kanji.get(&character).into_iter().flatten() {
            sounds_of(reading, first, &mut sounds);
        }
        steps_of(query, &sounds)
    })
}

fn word_steps<'a>(
    query: &str,
    known: &'a mut HashMap<(&'static str, bool), Vec<Step>>,
    word: &Word,
    first: bool,
) -> &'a [Step] {
    known.entry((word.word, first)).or_insert_with(|| {
        let mut sounds = Vec::new();
        for reading in &word.readings {
            sounds_of(reading, first, &mut sounds);
        }
        steps_of(query, &sounds)
    })
}
