use crate::{
    chars::{is_letter, is_mark, is_space},
    fold::fold_text,
};

/// Maximum prefix length compared for name similarity, in UTF-16 code units (matching `packages/core`).
const COMPARED_LENGTH: usize = 64;

/// Preprocessed name representation for computing similarity distances.
#[derive(Clone, Debug)]
pub struct ComparedName(Vec<u16>);

impl ComparedName {
    #[must_use]
    pub fn new(name: &str) -> Self {
        let folded = fold_text(name);
        let letters: String = folded
            .chars()
            .filter(|&each| is_letter(each) && !is_mark(each))
            .collect();
        let compared = if letters.is_empty() {
            folded.trim_matches(is_space)
        } else {
            &letters
        };
        Self(compared.encode_utf16().take(COMPARED_LENGTH).collect())
    }

    /// Returns the similarity distance from 0 (identical) to 4, matching `nameDistance` in `packages/core`.
    #[must_use]
    pub fn distance(&self, other: &Self) -> f64 {
        let (left, right) = (&self.0, &other.0);
        if left.is_empty() || right.is_empty() {
            return 4.0;
        }
        if left == right {
            return 0.0;
        }
        let (long, short) = if left.len() > right.len() {
            (left, right)
        } else {
            (right, left)
        };
        let class = if long.starts_with(short) {
            1.0
        } else if long.windows(short.len()).any(|part| part == short) {
            2.0
        } else {
            3.0
        };
        class + edits(left, right) as f64 / long.len() as f64
    }
}

/// Levenshtein distance.
fn edits(left: &[u16], right: &[u16]) -> usize {
    let mut distances: Vec<usize> = (0..=right.len()).collect();
    for (row, a) in left.iter().enumerate() {
        let mut diagonal = distances[0];
        distances[0] = row + 1;
        for (column, b) in right.iter().enumerate() {
            let changed = diagonal + usize::from(a != b);
            diagonal = distances[column + 1];
            distances[column + 1] = changed.min(diagonal + 1).min(distances[column] + 1);
        }
    }
    distances[right.len()]
}
