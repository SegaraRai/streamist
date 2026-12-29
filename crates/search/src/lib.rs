//! Rust port of `packages/core`'s `search` and `text/name-order.ts` for on-device library search
//! in the native apps. Parity is verified via shared test cases in `packages/core/src/search/cases.json`
//! (see `tests/parity.rs`).

mod chars;
mod fold;
mod ja;
mod matcher;
mod name_keys;
mod name_order;
mod similarity;

pub use chars::is_han;
pub use fold::{fold_text, letters_of};
pub use matcher::{MatchRank, SearchText, TextMatcher, can_be_read};
pub use name_keys::{artist_name_key, tag_name_key};
pub use name_order::name_sort_key;
pub use similarity::ComparedName;
