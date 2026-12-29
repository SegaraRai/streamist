//! Matches `shuffledBySeed` in `packages/core`.

fn hash(text: &str) -> u32 {
    let mut value = text.encode_utf16().fold(0x811c_9dc5_u32, |value, unit| {
        (value ^ u32::from(unit)).wrapping_mul(0x0100_0193)
    });
    value = (value ^ (value >> 16)).wrapping_mul(0x85eb_ca6b);
    value = (value ^ (value >> 13)).wrapping_mul(0xc2b2_ae35);
    value ^ (value >> 16)
}

/// Puts IDs in an order that looks random and depends only on `seed` and the IDs.
pub fn shuffled_by_seed(mut ids: Vec<String>, seed: &str) -> Vec<String> {
    ids.sort_by_cached_key(|id| (hash(&format!("{seed}:{id}")), id.clone()));
    ids
}
