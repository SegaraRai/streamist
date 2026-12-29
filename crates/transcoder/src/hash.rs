use std::{error::Error, ffi::OsString, path::Path, sync::atomic::AtomicBool};

use serde::Serialize;
use streamist_media::{
    audio::{self, Limits, Range},
    contract::SourceAudioInfo,
    encode_base64,
};

pub const USAGE: &str = "usage: streamist-transcoder hash INPUT [START-[END]]...";

/// CUE frames per second.
const TIME_BASE: u16 = 75;

#[derive(Debug, Serialize)]
pub(crate) struct HashResult {
    audio_info: SourceAudioInfo,
    /// Base64-encoded raw bytes of an embedded `CUESHEET` tag.
    #[serde(skip_serializing_if = "Option::is_none")]
    embedded_cue: Option<String>,
    /// One per requested range in order, or that of the whole file.
    pub(crate) pcm_sha256: Vec<String>,
}

/// A section of the file in CUE frames.
type Frames = (u64, Option<u64>);

/// `streamist-transcoder hash INPUT [START-[END]]...`: print the hashes that an import records as
/// `pcm_sha256`, of the whole file or of ranges in CUE frames (1/75 s), as JSON.
pub fn hash_local(args: &[OsString]) -> Result<(), Box<dyn Error>> {
    let [input, ranges @ ..] = args else {
        return Err(USAGE.into());
    };
    let ranges = ranges
        .iter()
        .map(|range| range.to_str().and_then(parse_range).ok_or(USAGE))
        .collect::<Result<Vec<_>, _>>()?;
    let result = hash_file(Path::new(input), &ranges)?;
    serde_json::to_writer(std::io::stdout().lock(), &result)?;
    Ok(())
}

fn parse_range(range: &str) -> Option<Frames> {
    let (start, end) = range.split_once('-')?;
    let end = match end {
        "" => None,
        end => Some(end.parse().ok()?),
    };
    Some((start.parse().ok()?, end))
}

pub(crate) fn hash_file(path: &Path, ranges: &[Frames]) -> Result<HashResult, Box<dyn Error>> {
    let file_bytes = std::fs::metadata(path)?.len();
    let mut input = audio::Input::open(path)?;
    let sample_rate = input.sample_rate();
    let audio_info = input.audio_info(file_bytes);
    let embedded_cue = input.tags().embedded_cue.as_deref().map(encode_base64);
    let ranges: Vec<Option<Range>> = if ranges.is_empty() {
        vec![None]
    } else {
        ranges
            .iter()
            .map(|&(start, end)| Some(Range::from_frames(sample_rate, TIME_BASE, start, end, 0, 0)))
            .collect()
    };
    Ok(HashResult {
        audio_info,
        embedded_cue,
        pcm_sha256: audio::hash_pcm(input, &ranges, &Limits::default(), &AtomicBool::new(false))?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges_of_cue_frames() {
        assert_eq!(parse_range("0-150"), Some((0, Some(150))));
        assert_eq!(parse_range("150-"), Some((150, None)));
        for range in ["", "150", "-150", "a-b", "1-2-3"] {
            assert_eq!(parse_range(range), None, "{range}");
        }
    }
}
