//! What `packages/core` does in `search` and `text/name-order.ts`, for the native apps, which search
//! the library on the device. Both have to agree: `tests/parity.rs` and the tests of `packages/core`
//! share the cases in `packages/core/src/search/cases.json`.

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
