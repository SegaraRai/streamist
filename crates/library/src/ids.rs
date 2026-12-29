//! Lists of UUIDs as `packIds` of `packages/core` writes them: their bytes in base64.

const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn pack_ids(ids: &[String]) -> String {
    let mut packed = String::with_capacity(ids.len() * 22 + 4);
    let (mut bits, mut held) = (0_u32, 0);
    let digits = ids
        .iter()
        .flat_map(|id| id.chars())
        .filter_map(|each| each.to_digit(16));
    for digit in digits {
        bits = bits << 4 | digit;
        held += 4;
        if held >= 6 {
            held -= 6;
            packed.push(char::from(DIGITS[(bits >> held & 63) as usize]));
        }
    }
    if held > 0 {
        packed.push(char::from(DIGITS[(bits << (6 - held) & 63) as usize]));
    }
    while !packed.len().is_multiple_of(4) {
        packed.push('=');
    }
    packed
}

/// Inverse of `packIds`, or `None` if the input is not valid packed UUIDs.
#[must_use]
pub fn unpack_ids(packed: &str) -> Option<Vec<String>> {
    let mut digits = String::with_capacity(packed.len() * 3 / 2);
    let (mut bits, mut held) = (0_u32, 0);
    for each in packed.trim_end_matches('=').bytes() {
        let value = DIGITS.iter().position(|&digit| digit == each)?;
        bits = bits << 6 | u32::try_from(value).ok()?;
        held += 6;
        while held >= 4 {
            held -= 4;
            digits.push(char::from_digit(bits >> held & 15, 16)?);
        }
    }
    Some(
        (0..digits.len() / 32)
            .map(|index| {
                let id = &digits[index * 32..][..32];
                [&id[..8], &id[8..12], &id[12..16], &id[16..20], &id[20..]].join("-")
            })
            .collect(),
    )
}
