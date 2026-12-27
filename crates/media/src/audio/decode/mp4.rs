//! The encoder delay and length of an MP4 audio track, which symphonia does not report: from the
//! track's edit list, or from the `iTunSMPB` tag that iTunes wrote before it used edit lists.

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

/// Range of decoded samples belonging to the actual recording (excluding encoder delay/padding).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Gapless {
    /// Leading encoder delay samples to skip.
    pub delay: u64,
    /// Recording length in samples.
    pub samples: u64,
}

/// Upper bound on `moov` box size to guard against malformed inputs.
const MAX_MOOV_BYTES: u64 = 256 * 1024 * 1024;

/// The boxes directly inside `data`, as (type, body).
fn boxes(mut data: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
    std::iter::from_fn(move || {
        let (header, rest) = data.split_at_checked(8)?;
        let kind = [header[4], header[5], header[6], header[7]];
        let size = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
        let (body, next) = match size {
            0 => (rest, &[][..]),
            1 => {
                let (size, rest) = rest.split_at_checked(8)?;
                let size = u64::from_be_bytes(size.try_into().ok()?);
                rest.split_at_checked(usize::try_from(size.checked_sub(16)?).ok()?)?
            }
            _ => rest.split_at_checked(usize::try_from(size.checked_sub(8)?).ok()?)?,
        };
        data = next;
        Some((kind, body))
    })
}

fn find<'a>(data: &'a [u8], path: &[&[u8; 4]]) -> Option<&'a [u8]> {
    path.iter().try_fold(data, |data, kind| {
        boxes(data)
            .find(|(found, _)| found == *kind)
            .map(|(_, body)| body)
    })
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

fn u64_at(data: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(data.get(at..at + 8)?.try_into().ok()?))
}

/// The field after the creation and modification times, which version 1 boxes hold in 64 bits: the
/// timescale of `mvhd` and `mdhd`, and the track ID of `tkhd`.
fn after_times(data: &[u8]) -> Option<u32> {
    u32_at(data, if *data.first()? == 1 { 20 } else { 12 })
}

/// The body of the file's `moov` box, or `None` when this is no MP4 file.
fn read_moov(path: &Path) -> Option<Vec<u8>> {
    let mut file = File::open(path).ok()?;
    let length = file.metadata().ok()?.len();
    let mut at = 0u64;
    while at + 8 <= length {
        let mut header = [0u8; 16];
        file.seek(SeekFrom::Start(at)).ok()?;
        file.read_exact(&mut header[..8]).ok()?;
        if at == 0 && &header[4..8] != b"ftyp" {
            return None;
        }
        let (size, header_size) = match u32_at(&header, 0)? {
            0 => (length - at, 8),
            1 => {
                file.read_exact(&mut header[8..]).ok()?;
                (u64_at(&header, 8)?, 16)
            }
            size => (u64::from(size), 8),
        };
        let body = size.checked_sub(header_size)?;
        if &header[4..8] == b"moov" {
            if body > MAX_MOOV_BYTES {
                return None;
            }
            let mut moov = Vec::new();
            file.take(body).read_to_end(&mut moov).ok()?;
            return Some(moov);
        }
        at = at.checked_add(size)?;
    }
    None
}

/// Reads the edit list of track `track_id`. `decoded` is the length of the whole decoded track, in
/// samples.
pub(super) fn edit_list(
    path: &Path,
    track_id: u32,
    sample_rate: u32,
    decoded: Option<u64>,
) -> Option<Gapless> {
    parse_edit_list(&read_moov(path)?, track_id, sample_rate, decoded)
}

fn parse_edit_list(
    moov: &[u8],
    track_id: u32,
    sample_rate: u32,
    decoded: Option<u64>,
) -> Option<Gapless> {
    let movie_scale = u64::from(after_times(find(moov, &[b"mvhd"])?)?);
    let track = boxes(moov)
        .filter(|(kind, _)| kind == b"trak")
        .map(|(_, body)| body)
        .find(|track| find(track, &[b"tkhd"]).and_then(after_times) == Some(track_id))?;
    let media_scale = u64::from(after_times(find(track, &[b"mdia", b"mdhd"])?)?);
    let list = find(track, &[b"edts", b"elst"])?;
    if movie_scale == 0 || media_scale == 0 {
        return None;
    }
    let wide = *list.first()? == 1;
    let entry_size = if wide { 20 } else { 12 };
    let mut edits = (0..u32_at(list, 4)? as usize).map_while(|index| {
        let at = 8 + index.checked_mul(entry_size)?;
        Some(if wide {
            (u64_at(list, at)?, u64_at(list, at + 8)? as i64)
        } else {
            (
                u64::from(u32_at(list, at)?),
                i64::from(u32_at(list, at + 4)? as i32),
            )
        })
    });
    // An empty edit only delays the track against a video. Several edits would rearrange the
    // recording; such a file is taken whole.
    let (duration, start) = edits.find(|(_, start)| *start >= 0)?;
    if edits.next().is_some() {
        return None;
    }
    let rescale = |value: u64, scale: u64| {
        u64::try_from(u128::from(value) * u128::from(sample_rate) / u128::from(scale)).ok()
    };
    let delay = rescale(start as u64, media_scale)?;
    let samples = rescale(duration, movie_scale)?;
    let rest = decoded.and_then(|decoded| decoded.checked_sub(delay));
    // Edit durations use the movie's often coarse timescale. When the edit ends within one tick
    // of the track's decoded end, prefer the exact decoded sample count.
    let tick = u64::from(sample_rate).div_ceil(movie_scale);
    match rest {
        Some(rest) if samples == 0 || rest.abs_diff(samples) <= tick => Some(Gapless {
            delay,
            samples: rest,
        }),
        Some(rest) if samples > rest => None,
        _ if samples == 0 => None,
        _ => Some(Gapless { delay, samples }),
    }
}

/// Reads an `iTunSMPB` tag: hexadecimal fields, of which the second is the delay, the third the
/// padding and the fourth the length.
pub(super) fn parse_itunsmpb(value: &str) -> Option<Gapless> {
    let mut fields = value
        .split_whitespace()
        .map(|field| u64::from_str_radix(field, 16).ok());
    let delay = fields.nth(1)??;
    let samples = fields.nth(1)??;
    (samples > 0).then_some(Gapless { delay, samples })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = (body.len() as u32 + 8).to_be_bytes().to_vec();
        out.extend(kind);
        out.extend(body);
        out
    }

    /// Version 0 of `mvhd`, `mdhd` or `tkhd` up to the field after its times.
    fn timed(kind: &[u8; 4], value: u32) -> Vec<u8> {
        let mut body = vec![0; 12];
        body.extend(value.to_be_bytes());
        atom(kind, &body)
    }

    fn moov(movie_scale: u32, edits: &[(u32, i32)]) -> Vec<u8> {
        let mut list = vec![0; 4];
        list.extend((edits.len() as u32).to_be_bytes());
        for (duration, start) in edits {
            list.extend(duration.to_be_bytes());
            list.extend(start.to_be_bytes());
            list.extend([0, 1, 0, 0]);
        }
        let track = [
            timed(b"tkhd", 7),
            atom(b"edts", &atom(b"elst", &list)),
            atom(b"mdia", &timed(b"mdhd", 44_100)),
        ]
        .concat();
        [timed(b"mvhd", movie_scale), atom(b"trak", &track)].concat()
    }

    fn gapless(delay: u64, samples: u64) -> Option<Gapless> {
        Some(Gapless { delay, samples })
    }

    #[test]
    fn takes_the_exact_end_of_the_track_over_a_rounded_edit() {
        let moov = moov(1_000, &[(5_000, 1_024)]);
        let parse = |decoded| parse_edit_list(&moov, 7, 44_100, decoded);
        assert_eq!(parse(Some(1_024 + 220_510)), gapless(1_024, 220_510));
        assert_eq!(parse(Some(1_024 + 221_184)), gapless(1_024, 220_500));
        assert_eq!(parse(None), gapless(1_024, 220_500));
        assert_eq!(parse_edit_list(&moov, 8, 44_100, None), None);
    }

    #[test]
    fn skips_an_empty_edit_and_leaves_rearranged_tracks_whole() {
        let parse = |edits: &[(u32, i32)]| parse_edit_list(&moov(44_100, edits), 7, 44_100, None);
        assert_eq!(parse(&[(100, -1), (500, 2_112)]), gapless(2_112, 500));
        assert_eq!(parse(&[(500, 2_112), (500, 9_000)]), None);
        assert_eq!(parse(&[]), None);
    }

    #[test]
    fn rejects_truncated_boxes() {
        let moov = moov(1_000, &[(5_000, 1_024)]);
        for length in 0..moov.len() {
            let _ = parse_edit_list(&moov[..length], 7, 44_100, Some(1));
        }
    }

    #[test]
    fn reads_the_itunes_tag() {
        let tag = " 00000000 00000840 000001C0 0000000000035D00 00000000 00000000";
        assert_eq!(parse_itunsmpb(tag), gapless(2_112, 220_416));
        assert_eq!(parse_itunsmpb("00000000 zz"), None);
        assert_eq!(parse_itunsmpb(""), None);
    }
}
