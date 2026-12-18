//! Audio: decode any supported source, downmix to stereo, resample to 48 kHz with libsoxr,
//! encode Opus with libopus and mux WebM, for every requested range and bitrate, and analyse
//! each range once on the way.

pub mod analysis;
mod ape;
mod decode;
mod mp4;
mod opus;
mod opus_input;
mod resample;
mod tak;
mod tta;
mod wavpack;
mod webm;

use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
};

pub use analysis::Analysis;
pub use decode::{Container, Decoder};
pub use opus::SAMPLE_RATE;

use analysis::{OutputAnalyzer, SourceAnalyzer};
use opus::Encoder;
use resample::Resampler;

/// Confirm the statically linked encoder and resampler initialise.
pub fn verify() -> Result<(), String> {
    Encoder::new(96)?;
    Resampler::new(44_100, SAMPLE_RATE, 2)?;
    Ok(())
}

/// A section of the source to encode, in source samples, with silence added around it in
/// output samples (CUE pregap and gap directives).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Range {
    pub start: u64,
    pub end: Option<u64>,
    pub prepend: u64,
    pub append: u64,
}

impl Range {
    /// Convert a millisecond range.
    pub fn from_milliseconds(sample_rate: u32, start: u64, end: Option<u64>) -> Self {
        let source = |ms: u64| (u128::from(ms) * u128::from(sample_rate) / 1_000) as u64;
        Self {
            start: source(start),
            end: end.map(source),
            prepend: 0,
            append: 0,
        }
    }

    /// Convert a frame range with time base `time_base` (75 for CUE sheets).
    pub fn from_frames(
        sample_rate: u32,
        time_base: u16,
        start: u64,
        end: Option<u64>,
        prepend: u64,
        append: u64,
    ) -> Self {
        let source = |frames: u64| frames * u64::from(sample_rate) / u64::from(time_base);
        let output = |frames: u64| frames * u64::from(opus::SAMPLE_RATE) / u64::from(time_base);
        Self {
            start: source(start),
            end: end.map(source),
            prepend: output(prepend),
            append: output(append),
        }
    }
}

pub struct Variant {
    pub bitrate_kbps: u16,
    pub path: PathBuf,
}

/// One output group: every variant shares the decoded and resampled signal of its range.
pub struct Job {
    pub range: Option<Range>,
    pub variants: Vec<Variant>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Encoded {
    /// Playable 48 kHz samples, excluding encoder delay and padding.
    pub samples: u64,
    pub analysis: Analysis,
}

impl Encoded {
    pub fn duration_ms(&self) -> u64 {
        (self.samples * 1_000).div_ceil(u64::from(opus::SAMPLE_RATE))
    }
}

/// Resource bounds for [`encode`]; the defaults leave both unbounded for local runs.
#[derive(Clone, Copy, Debug, Default)]
pub struct Limits {
    /// Parallel jobs; defaults to half the available cores.
    pub workers: Option<usize>,
    /// Longest accepted source, in milliseconds.
    pub max_source_ms: Option<u64>,
}

/// The encoder delay and the packets of one finished variant.
type EncodedPackets = (usize, Vec<Vec<u8>>);

/// An encoder running on its own thread, fed shared chunks of 48 kHz stereo samples.
struct Worker {
    sender: mpsc::SyncSender<Arc<[f32]>>,
    handle: thread::JoinHandle<Result<EncodedPackets, String>>,
}

impl Worker {
    fn spawn(bitrate_kbps: u16) -> Result<Self, String> {
        let mut encoder = Encoder::new(bitrate_kbps)?;
        let (sender, receiver) = mpsc::sync_channel::<Arc<[f32]>>(32);
        let handle = thread::Builder::new()
            .name(format!("opus-{bitrate_kbps}"))
            .spawn(move || {
                let mut packets = Vec::new();
                for chunk in receiver {
                    encoder.push(&chunk, &mut packets)?;
                }
                let pre_skip = encoder.lookahead();
                encoder.finish(&mut packets)?;
                Ok((pre_skip, packets))
            })
            .map_err(|error| format!("cannot start encoder: {error}"))?;
        Ok(Self { sender, handle })
    }
}

/// The output analyzer on its own thread, fed the same chunks as the encoders.
struct AnalysisWorker {
    sender: mpsc::SyncSender<Arc<[f32]>>,
    handle: thread::JoinHandle<OutputAnalyzer>,
}

impl AnalysisWorker {
    fn spawn() -> Result<Self, String> {
        let (sender, receiver) = mpsc::sync_channel::<Arc<[f32]>>(32);
        let handle = thread::Builder::new()
            .name("analysis".into())
            .spawn(move || {
                let mut analyzer = OutputAnalyzer::new();
                for chunk in receiver {
                    analyzer.push(&chunk);
                }
                analyzer
            })
            .map_err(|error| format!("cannot start analysis: {error}"))?;
        Ok(Self { sender, handle })
    }
}

struct Sink {
    resampler: Option<Resampler>,
    encoders: Vec<Worker>,
    analyzer: AnalysisWorker,
    samples: u64,
    resampled: Vec<f32>,
}

impl Sink {
    fn feed(&mut self, samples: &[f32]) -> Result<(), String> {
        let output = if let Some(resampler) = &mut self.resampler {
            self.resampled.clear();
            resampler.process(samples, &mut self.resampled)?;
            &self.resampled[..]
        } else {
            samples
        };
        let chunk: Arc<[f32]> = Arc::from(output);
        self.send(chunk)
    }

    fn send(&mut self, chunk: Arc<[f32]>) -> Result<(), String> {
        if chunk.is_empty() {
            return Ok(());
        }
        self.samples += (chunk.len() / 2) as u64;
        for worker in &self.encoders {
            // A closed channel means the worker failed; its error surfaces on join.
            let _ = worker.sender.send(chunk.clone());
        }
        let _ = self.analyzer.sender.send(chunk);
        Ok(())
    }

    fn silence(&mut self, frames: u64) -> Result<(), String> {
        let mut left = frames;
        while left > 0 {
            let take = left.min(48_000);
            self.send(Arc::from(vec![0.0f32; take as usize * 2]))?;
            left -= take;
        }
        Ok(())
    }
}

/// A probed input. The first range consumes the decoder used for metadata and limits.
pub struct Input<'a> {
    path: &'a Path,
    container: Container,
    decoder: Decoder,
}

impl<'a> Input<'a> {
    pub fn open(path: &'a Path) -> Result<Self, String> {
        let container = Container::detect(path)?;
        let decoder = Decoder::open_container(path, container)?;
        Ok(Self {
            path,
            container,
            decoder,
        })
    }

    pub fn sample_rate(&self) -> u32 {
        self.decoder.sample_rate
    }

    pub fn audio_info(&self, file_bytes: u64) -> crate::contract::SourceAudioInfo {
        self.decoder.audio_info(file_bytes)
    }

    pub fn tags(&mut self) -> crate::tags::SourceTags {
        self.decoder.tags(self.path)
    }
}

/// Encode every job. Jobs run in parallel, each with its own decoder that seeks to its range
/// when the format allows it; two encoder threads per job share its resampled signal.
/// Setting `cancel` stops every job at its next decoded chunk.
pub fn encode(
    input: Input<'_>,
    jobs: &[Job],
    limits: &Limits,
    cancel: &AtomicBool,
) -> Result<Vec<Encoded>, String> {
    if let Some(max) = limits.max_source_ms {
        // Encoding costs roughly 0.04 CPU seconds per second of audio, and the packets of
        // every variant stay in memory until the track is muxed, so the source length bounds
        // both. Sources without a known length are rejected when a limit applies.
        match input.decoder.duration_ms() {
            Some(duration) if duration <= max => {}
            Some(duration) => {
                return Err(format!(
                    "audio is {duration} ms long; the limit is {max} ms"
                ));
            }
            None => {
                return Err("audio length is unknown and a length limit applies".into());
            }
        }
    }
    // Half the cores by default: each job also runs one encoder thread per variant. Under a
    // container CPU quota `available_parallelism` already reports the quota.
    let workers = limits
        .workers
        .unwrap_or_else(|| thread::available_parallelism().map_or(1, |cores| cores.get() / 2))
        .clamp(1, jobs.len().max(1));
    let Input {
        path,
        container,
        decoder,
    } = input;
    // Reserve range zero for the worker that owns the already-open decoder.
    let next = std::sync::atomic::AtomicUsize::new(1);
    let failed = AtomicBool::new(false);
    let first_error = std::sync::Mutex::new(None::<String>);
    let stop = || cancel.load(Ordering::Relaxed) || failed.load(Ordering::Relaxed);
    let results: Vec<std::sync::Mutex<Option<Encoded>>> =
        jobs.iter().map(|_| std::sync::Mutex::new(None)).collect();
    let worker = |mut first: Option<Decoder>| {
        loop {
            let index = if first.is_some() {
                0
            } else {
                next.fetch_add(1, Ordering::Relaxed)
            };
            let Some(job) = jobs.get(index) else {
                break;
            };
            let decoder = first
                .take()
                .map_or_else(|| Decoder::open_container(path, container), Ok);
            match decoder.and_then(|decoder| encode_job(decoder, job, &stop)) {
                Ok(encoded) => *results[index].lock().expect("result lock") = Some(encoded),
                Err(error) => {
                    // Stop the other workers too; the first failure is reported, not
                    // the cancellations it causes.
                    if !failed.swap(true, Ordering::Relaxed) {
                        *first_error.lock().expect("error lock") = Some(error);
                    }
                    next.store(jobs.len(), Ordering::Relaxed);
                }
            }
        }
    };
    thread::scope(|scope| {
        scope.spawn(|| worker(Some(decoder)));
        for _ in 1..workers {
            scope.spawn(|| worker(None));
        }
    });
    if let Some(error) = first_error.into_inner().expect("error lock") {
        return Err(error);
    }
    results
        .into_iter()
        .map(|slot| {
            slot.into_inner()
                .expect("result lock")
                .ok_or_else(|| "encoding was cancelled".to_owned())
        })
        .collect()
}

fn encode_job(
    mut decoder: Decoder,
    job: &Job,
    stop: &impl Fn() -> bool,
) -> Result<Encoded, String> {
    let rate = decoder.sample_rate;
    let range = job.range.unwrap_or(Range {
        start: 0,
        end: None,
        prepend: 0,
        append: 0,
    });
    if range.end.is_some_and(|end| end <= range.start) {
        return Err("range end must follow its start".to_owned());
    }
    let mut sink = Sink {
        resampler: (rate != opus::SAMPLE_RATE)
            .then(|| Resampler::new(rate, opus::SAMPLE_RATE, 2))
            .transpose()?,
        encoders: job
            .variants
            .iter()
            .map(|variant| Worker::spawn(variant.bitrate_kbps))
            .collect::<Result<_, String>>()?,
        analyzer: AnalysisWorker::spawn()?,
        samples: 0,
        resampled: Vec::new(),
    };
    sink.silence(range.prepend)?;
    decoder.seek(range.start);
    let end = range.end.unwrap_or(u64::MAX);
    let mut source = SourceAnalyzer::new(decoder.source_channels());
    let mut chunk = Vec::new();
    let mut reached = 0u64;
    loop {
        if stop() {
            return Err("encoding was cancelled".into());
        }
        chunk.clear();
        let Some(position) = decoder.next_chunk(&mut chunk)? else {
            break;
        };
        let chunk_end = position + (chunk.len() / 2) as u64;
        reached = reached.max(chunk_end);
        let from = range.start.max(position);
        let to = end.min(chunk_end);
        if from < to {
            let channels = decoder.source_channels();
            source.push(
                &decoder.source_samples()
                    [(from - position) as usize * channels..(to - position) as usize * channels],
            );
            sink.feed(&chunk[((from - position) * 2) as usize..((to - position) * 2) as usize])?;
        }
        if chunk_end >= end {
            break;
        }
    }
    if range.start >= reached {
        return Err("range starts after the end of the audio".into());
    }
    if let Some(mut resampler) = sink.resampler.take() {
        let mut tail = Vec::new();
        resampler.process(&[], &mut tail)?;
        sink.send(Arc::from(tail))?;
    }
    sink.silence(range.append)?;
    let samples = sink.samples;
    drop(sink.analyzer.sender);
    let analyzer = sink
        .analyzer
        .handle
        .join()
        .map_err(|_| "analysis thread panicked".to_owned())?;
    for (worker, variant) in sink.encoders.into_iter().zip(&job.variants) {
        drop(worker.sender);
        let (pre_skip, packets) = worker
            .handle
            .join()
            .map_err(|_| "encoder thread panicked".to_owned())??;
        let file = std::fs::File::create(&variant.path)
            .map_err(|error| format!("cannot create output: {error}"))?;
        let mut writer = std::io::BufWriter::new(file);
        webm::mux_to(&mut writer, &packets, pre_skip, samples)
            .and_then(|()| std::io::Write::flush(&mut writer))
            .map_err(|error| format!("cannot write output: {error}"))?;
    }
    Ok(Encoded {
        samples,
        analysis: analyzer.finish(rate, source.finish()),
    })
}
