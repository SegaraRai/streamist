//! `encode_audio INPUT RANGES_JSON OUT_PREFIX`: encode every range of a JSON list
//! `[[start, end|null], ...]` (CUE frames) at 96 and 192 kbps and report timing.
//! `AUDIO_WORKERS` and `MAX_AUDIO_SECONDS` set the [`Limits`] as in the service.

use std::{path::PathBuf, sync::atomic::AtomicBool, time::Instant};

use streamist_media::audio::{Input, Job, Limits, Range, Variant, encode};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let input = PathBuf::from(&args[0]);
    let source = Input::open(&input).unwrap();
    let rate = source.sample_rate();
    let ranges: Vec<(u64, Option<u64>)> =
        serde_json::from_str(&std::fs::read_to_string(&args[1]).unwrap()).unwrap();
    let jobs: Vec<Job> = ranges
        .iter()
        .enumerate()
        .map(|(index, (start, end))| Job {
            range: Some(Range::from_frames(rate, 75, *start, *end, 0, 0)),
            variants: [96, 192]
                .map(|bitrate_kbps| Variant {
                    bitrate_kbps,
                    path: PathBuf::from(format!(
                        "{}-{:02}-{bitrate_kbps}.weba",
                        args[2],
                        index + 1
                    )),
                })
                .into(),
        })
        .collect();
    let began = Instant::now();
    let env = |name: &str| {
        std::env::var(name)
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
    };
    let limits = Limits {
        workers: env("AUDIO_WORKERS").map(|value| value as usize),
        max_source_ms: env("MAX_AUDIO_SECONDS").map(|value| value * 1_000),
    };
    let encoded = encode(source, &jobs, &limits, &AtomicBool::new(false)).unwrap();
    let total: u64 = encoded.iter().map(|value| value.samples).sum();
    println!(
        "{} tracks, {:.1} s of audio in {:?}",
        encoded.len(),
        total as f64 / 48_000.0,
        began.elapsed()
    );
}
