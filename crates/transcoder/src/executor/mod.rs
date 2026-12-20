// Idempotent HTTP execution is only reachable through the server; `local` runs one job.
#![cfg_attr(not(feature = "server"), allow(dead_code))]

//! Job execution: download the input once, run every requested output through the in-process
//! media pipelines, and upload the results to their signed destinations.

mod local;
mod validate;

pub use local::convert_local;
pub use validate::validate_job;

use std::{
    collections::{HashMap, HashSet},
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

#[cfg(test)]
use std::sync::atomic::AtomicUsize;

use reqwest::Client;
use streamist_media::{
    audio::{self, Job, Limits, Range, Variant},
    contract::SourceAudioInfo,
    encode_base64,
    image::{self, OutputFormat, Raster, ResizeSpace},
    tags,
};
use tempfile::TempDir;
use tokio::{
    sync::{Mutex, Semaphore},
    time::timeout,
};
use tracing::{info, warn};

use crate::{
    config::Config,
    contract::{
        AudioCodec, BatchOutput, EmbeddedPicture, ImageSource, InputResult, InspectAudioRange,
        InspectKind, JobRequest, JobResult, JobStatus, Operation, OutputObject, OutputResult,
    },
    error::AppError,
    http_io,
};

const IMAGE_FORMAT: OutputFormat = OutputFormat::Avif;

/// Check that the statically linked codecs initialise, so a broken build fails at startup
/// rather than on its first job.
pub fn verify_runtime() -> Result<(), AppError> {
    audio::verify().map_err(AppError::Media)?;
    image::verify().map_err(AppError::Media)
}

pub struct Executor {
    config: Config,
    client: Client,
    permits: Arc<Semaphore>,
    jobs: Arc<Mutex<HashMap<String, JobState>>>,
    #[cfg(test)]
    io_counts: Arc<TestIoCounts>,
}

#[cfg(test)]
#[derive(Default)]
struct TestIoCounts {
    downloads: AtomicUsize,
}

#[derive(Clone, Copy)]
enum InputSource<'a> {
    Download,
    Local(&'a Path),
}

#[derive(Clone)]
enum JobState {
    Running(u64),
    Completed(u64, Box<JobResult>),
}

enum AudioOutcome {
    Encoded {
        encoded: Vec<audio::Encoded>,
        tags: tags::SourceTags,
        audio_info: SourceAudioInfo,
    },
    CueDetected {
        cue: Vec<u8>,
        duration_ms: Option<u64>,
        tags: tags::SourceTags,
        audio_info: SourceAudioInfo,
    },
}

impl Executor {
    pub fn new(config: Config) -> Result<Self, AppError> {
        if config.concurrency == 0 {
            return Err(AppError::Invalid("MAX_CONCURRENCY must be positive".into()));
        }
        if config.max_idempotency_entries == 0 {
            return Err(AppError::Invalid(
                "MAX_IDEMPOTENCY_ENTRIES must be positive".into(),
            ));
        }
        Ok(Self {
            client: http_io::client()?,
            permits: Arc::new(Semaphore::new(config.concurrency)),
            jobs: Arc::new(Mutex::new(HashMap::new())),
            #[cfg(test)]
            io_counts: Arc::new(TestIoCounts::default()),
            config,
        })
    }

    pub async fn execute(&self, request: JobRequest) -> Result<JobResult, AppError> {
        validate_job(&request, self.config.allow_http_localhost)?;
        let fingerprint = fingerprint(&request)?;
        {
            let mut jobs = self.jobs.lock().await;
            match jobs.get(&request.job_id) {
                Some(JobState::Running(saved)) if *saved == fingerprint => {
                    return Err(AppError::AlreadyRunning);
                }
                Some(JobState::Completed(saved, result)) if *saved == fingerprint => {
                    return Ok(result.as_ref().clone());
                }
                Some(_) => return Err(AppError::IdempotencyConflict),
                None => {
                    if jobs.len() >= self.config.max_idempotency_entries {
                        let evictable = jobs.iter().find_map(|(key, state)| {
                            matches!(state, JobState::Completed(_, _)).then(|| key.clone())
                        });
                        if let Some(key) = evictable {
                            jobs.remove(&key);
                        } else {
                            return Err(AppError::Busy);
                        }
                    }
                    jobs.insert(request.job_id.clone(), JobState::Running(fingerprint));
                }
            }
        }

        let result = self.execute_inner(&request, InputSource::Download).await;
        match &result {
            Ok(value) if matches!(value.status, JobStatus::Completed) => {
                self.jobs.lock().await.insert(
                    request.job_id.clone(),
                    JobState::Completed(fingerprint, Box::new(value.clone())),
                );
            }
            _ => {
                self.jobs.lock().await.remove(&request.job_id);
            }
        }

        if let Some(callback) = &request.callback_url {
            let callback_body = match &result {
                Ok(value) => serde_json::to_value(value),
                Err(error) => Ok(serde_json::json!({
                    "job_id": request.job_id,
                    "status": "failed",
                    "error": error.to_string()
                })),
            };
            if let Ok(body) = callback_body {
                match timeout(
                    std::time::Duration::from_secs(10),
                    self.client.post(callback.clone()).json(&body).send(),
                )
                .await
                {
                    Ok(Ok(response)) if response.status().is_success() => {}
                    Ok(Ok(response)) => warn!(
                        job_id = %request.job_id,
                        status = %response.status(),
                        "callback returned a failure status"
                    ),
                    Ok(Err(error)) => {
                        warn!(job_id = %request.job_id, %error, "callback delivery failed")
                    }
                    Err(_) => warn!(job_id = %request.job_id, "callback delivery timed out"),
                }
            }
        }
        result
    }

    /// Run a batch request against a file on this machine. Outputs still go to the signed URLs,
    /// so a local run produces exactly what a container run would.
    pub async fn execute_local(
        &self,
        request: &JobRequest,
        input: &Path,
    ) -> Result<JobResult, AppError> {
        validate_job(request, self.config.allow_http_localhost)?;
        self.execute_inner(request, InputSource::Local(input)).await
    }

    /// Run a request on this machine by downloading `request.input.url` (e.g. local backfill or
    /// image refresh against objects already stored in R2).
    pub async fn execute_remote(&self, request: &JobRequest) -> Result<JobResult, AppError> {
        validate_job(request, self.config.allow_http_localhost)?;
        self.execute_inner(request, InputSource::Download).await
    }

    async fn execute_inner(
        &self,
        request: &JobRequest,
        source: InputSource<'_>,
    ) -> Result<JobResult, AppError> {
        let _permit = self
            .permits
            .clone()
            .try_acquire_owned()
            .map_err(|_| AppError::Busy)?;
        info!(job_id = %request.job_id, "job started");
        let future = self.process(request, source);
        let result = timeout(self.config.max_duration, future)
            .await
            .map_err(|_| AppError::Timeout)??;
        info!(job_id = %request.job_id, outputs = result.outputs.len(), "job completed");
        Ok(result)
    }

    async fn process(
        &self,
        request: &JobRequest,
        source: InputSource<'_>,
    ) -> Result<JobResult, AppError> {
        // Dropping this future (the job timeout) stops the blocking media work it started.
        let cancel = CancelOnDrop::default();
        let temp = TempDir::new().map_err(|e| AppError::Internal(e.to_string()))?;
        let (input, downloaded) = match source {
            InputSource::Download => {
                let input = temp.path().join("input");
                #[cfg(test)]
                self.io_counts.downloads.fetch_add(1, Ordering::Relaxed);
                let downloaded = http_io::download(
                    &self.client,
                    &request.input.url,
                    &input,
                    self.config.max_input_bytes,
                )
                .await?;
                (input, downloaded)
            }
            InputSource::Local(path) => {
                let local = http_io::local_input(path, self.config.max_input_bytes).await?;
                (path.to_path_buf(), local)
            }
        };
        if request
            .input
            .expected_size_bytes
            .is_some_and(|expected| expected != downloaded.bytes)
        {
            return Err(AppError::Invalid(format!(
                "downloaded size {} did not match expected size",
                downloaded.bytes
            )));
        }
        if request
            .input
            .expected_sha256
            .as_ref()
            .is_some_and(|expected| !expected.eq_ignore_ascii_case(&downloaded.sha256))
        {
            return Err(AppError::Invalid(
                "downloaded SHA-256 did not match expected digest".into(),
            ));
        }

        if let Operation::Inspect { kind, ranges } = &request.operation {
            return self
                .run_inspect(
                    &request.job_id,
                    &input,
                    downloaded,
                    *kind,
                    ranges,
                    &cancel.0,
                )
                .await;
        }

        let plan = Plan::new(&request.operation, temp.path());
        let allow_embedded_cue = matches!(
            request.operation,
            Operation::Batch {
                allow_embedded_cue: true,
                ..
            }
        );
        // Tags come from the audio source; embedded artwork is one of them.
        let mut results: HashMap<usize, OutputResult> = HashMap::new();
        let mut source_tags = None;
        let mut audio_info = None;
        let mut image_info = None;
        if !plan.audio.is_empty() {
            match self
                .encode_audio(
                    &input,
                    downloaded.bytes,
                    &plan.ranges,
                    &plan.audio,
                    allow_embedded_cue,
                    &cancel.0,
                )
                .await?
            {
                AudioOutcome::CueDetected {
                    cue,
                    duration_ms,
                    tags,
                    audio_info: info,
                } => {
                    return Ok(JobResult {
                        job_id: request.job_id.clone(),
                        status: JobStatus::CueDetected,
                        input: InputResult {
                            bytes: downloaded.bytes,
                            sha256: downloaded.sha256,
                            crc32: downloaded.crc32,
                            audio_info: Some(info),
                            image_info: None,
                        },
                        outputs: Vec::new(),
                        discarded_outputs: Vec::new(),
                        source_metadata: Some(tags.metadata),
                        embedded_pictures: Vec::new(),
                        skipped_pictures: 0,
                        embedded_cue: Some(encode_base64(&cue)),
                        audio_duration_ms: duration_ms,
                    });
                }
                AudioOutcome::Encoded {
                    encoded,
                    tags,
                    audio_info: info,
                } => {
                    source_tags = Some(tags);
                    audio_info = Some(info);
                    let mut analysed = HashSet::new();
                    for target in &plan.audio {
                        let mut uploaded = self
                            .upload_output(
                                &target.name,
                                &target.path,
                                target.output,
                                audio_content_type(target.codec),
                                Some(encoded[target.range].duration_ms()),
                            )
                            .await?;
                        remove(&target.path).await?;
                        if analysed.insert(target.range) {
                            uploaded.analysis = Some(encoded[target.range].analysis.clone());
                        }
                        results.insert(target.position, uploaded);
                    }
                }
            }
        } else if !plan.embedded_images.is_empty() || !plan.pictures.is_empty() {
            let input = input.clone();
            source_tags = Some(blocking(move || Ok(tags::read(&input))).await?);
        }

        if !plan.input_images.is_empty() {
            let (decoded, info) = {
                let input = input.clone();
                blocking(move || image::decode_file_with_info(&input)).await?
            };
            image_info = Some(info);
            self.render_images(
                decoded,
                &plan.input_images,
                temp.path(),
                &cancel.0,
                &mut results,
            )
            .await?;
        }

        let mut discarded_outputs = Vec::new();
        let mut embedded_pictures = Vec::new();
        let mut skipped_pictures = 0;
        let requested: Vec<u8> = {
            let mut indexes: Vec<u8> = plan
                .embedded_images
                .iter()
                .map(|target| target.picture)
                .chain(plan.pictures.iter().map(|target| target.picture))
                .collect();
            indexes.sort_unstable();
            indexes.dedup();
            indexes
        };
        if let Some(&last) = requested.last() {
            let pictures = source_tags
                .as_ref()
                .map(|tags| tags.pictures.as_slice())
                .unwrap_or_default();
            skipped_pictures = pictures.len().saturating_sub(usize::from(last) + 1) as u32;
            for index in requested {
                let images: Vec<_> = plan
                    .embedded_images
                    .iter()
                    .filter(|target| target.picture == index)
                    .cloned()
                    .collect();
                let originals: Vec<_> = plan
                    .pictures
                    .iter()
                    .filter(|target| target.picture == index)
                    .collect();
                let picture = pictures.get(usize::from(index));
                let decoded = match picture {
                    Some(picture) => {
                        let bytes = picture.data.clone();
                        match blocking(move || image::decode_with_info(&bytes)).await {
                            Ok(pair) => Some(pair),
                            Err(error) => {
                                warn!(job_id = %request.job_id, picture = index, %error, "embedded picture is unreadable");
                                None
                            }
                        }
                    }
                    None => None,
                };
                let (Some(picture), Some((decoded, picture_image_info))) = (picture, decoded)
                else {
                    for target in &images {
                        if !target.optional {
                            return Err(AppError::Invalid(
                                "input has no supported embedded artwork".into(),
                            ));
                        }
                        discarded_outputs.push(target.name.clone());
                    }
                    discarded_outputs.extend(originals.iter().map(|target| target.name.clone()));
                    continue;
                };
                if !images.is_empty() {
                    self.render_images(decoded, &images, temp.path(), &cancel.0, &mut results)
                        .await?;
                }
                let media_type = picture
                    .media_type
                    .as_deref()
                    .filter(|media_type| is_image_media_type(media_type))
                    .unwrap_or("application/octet-stream");
                for target in originals {
                    let path = temp
                        .path()
                        .join(format!("output-{}.picture", target.position));
                    tokio::fs::write(&path, &picture.data)
                        .await
                        .map_err(|error| AppError::Internal(error.to_string()))?;
                    let uploaded = self
                        .upload_output(&target.name, &path, target.output, media_type, None)
                        .await?;
                    remove(&path).await?;
                    results.insert(target.position, uploaded);
                }
                embedded_pictures.push(EmbeddedPicture {
                    picture: index,
                    sha256: sha256_hex(&picture.data),
                    media_type: Some(media_type.to_owned()),
                    kind: picture.kind.map(str::to_owned),
                    image_info: Some(picture_image_info),
                });
            }
        }

        let mut outputs = Vec::with_capacity(results.len());
        for position in 0..plan.outputs {
            if let Some(result) = results.remove(&position) {
                outputs.push(result);
            }
        }
        Ok(JobResult {
            job_id: request.job_id.clone(),
            status: JobStatus::Completed,
            input: InputResult {
                bytes: downloaded.bytes,
                sha256: downloaded.sha256,
                crc32: downloaded.crc32,
                audio_info,
                image_info,
            },
            outputs,
            discarded_outputs,
            source_metadata: source_tags.map(|tags| tags.metadata),
            embedded_pictures,
            skipped_pictures,
            embedded_cue: None,
            audio_duration_ms: None,
        })
    }

    /// Measure source metadata, image placeholder, or audio analysis without encoding outputs.
    async fn run_inspect(
        &self,
        job_id: &str,
        input: &Path,
        downloaded: http_io::TransferResult,
        kind: InspectKind,
        ranges: &[InspectAudioRange],
        cancel: &Arc<AtomicBool>,
    ) -> Result<JobResult, AppError> {
        let zero_sha = "0".repeat(64);
        match kind {
            InspectKind::Image => {
                let input = input.to_path_buf();
                let cancel = cancel.clone();
                let (info, width, height, palette, placeholder) = blocking(move || {
                    let (source, info) = image::decode_file_with_info(&input)?;
                    let rendition =
                        image::render(source, &[], IMAGE_FORMAT, ResizeSpace::Linear, &cancel)?;
                    let palette = image::palette(&rendition.thumbnail);
                    let placeholder = image::placeholder(&rendition.thumbnail);
                    Ok((
                        info,
                        rendition.width,
                        rendition.height,
                        palette,
                        placeholder,
                    ))
                })
                .await?;
                Ok(JobResult {
                    job_id: job_id.to_owned(),
                    status: JobStatus::Completed,
                    input: InputResult {
                        bytes: downloaded.bytes,
                        sha256: downloaded.sha256,
                        crc32: downloaded.crc32,
                        audio_info: None,
                        image_info: Some(info),
                    },
                    outputs: vec![OutputResult {
                        name: "image".to_owned(),
                        bytes: 0,
                        content_type: "application/octet-stream".to_owned(),
                        sha256: zero_sha,
                        crc32: 0,
                        duration_ms: None,
                        width: Some(u64::from(width)),
                        height: Some(u64::from(height)),
                        palette: Some(palette),
                        placeholder: Some(placeholder),
                        analysis: None,
                    }],
                    discarded_outputs: Vec::new(),
                    source_metadata: None,
                    embedded_pictures: Vec::new(),
                    skipped_pictures: 0,
                    embedded_cue: None,
                    audio_duration_ms: None,
                })
            }
            InspectKind::Audio => {
                let input = input.to_path_buf();
                let file_bytes = downloaded.bytes;
                let range_specs: Vec<(String, RangeSpec)> = ranges
                    .iter()
                    .map(|r| {
                        let spec = match (r.start_frame, r.end_frame) {
                            (None, None)
                                if r.prepend_silence_frames == 0
                                    && r.append_silence_frames == 0 =>
                            {
                                RangeSpec::Whole
                            }
                            (start, end) => RangeSpec::Frames {
                                start: start.unwrap_or(0),
                                end,
                                time_base: r.time_base,
                                prepend: r.prepend_silence_frames,
                                append: r.append_silence_frames,
                            },
                        };
                        (r.name.clone(), spec)
                    })
                    .collect();
                let limits = Limits {
                    workers: self.config.audio_workers,
                    max_source_ms: self
                        .config
                        .max_audio_duration
                        .map(|duration| duration.as_millis() as u64),
                };
                let cancel = cancel.clone();
                let (audio_info, tags, outputs) = blocking(move || {
                    let mut source = audio::Input::open(&input)?;
                    let sample_rate = source.sample_rate();
                    let audio_info = source.audio_info(file_bytes);
                    let tags = source.tags();
                    let jobs: Vec<Job> = range_specs
                        .iter()
                        .map(|(_, spec)| Job {
                            range: spec.resolve(sample_rate),
                            variants: Vec::new(),
                        })
                        .collect();
                    let encoded = audio::encode(source, &jobs, &limits, &cancel)?;
                    let outputs = range_specs
                        .into_iter()
                        .zip(encoded)
                        .map(|((name, _), item)| OutputResult {
                            name,
                            bytes: 0,
                            content_type: "application/octet-stream".to_owned(),
                            sha256: zero_sha.clone(),
                            crc32: 0,
                            duration_ms: Some(
                                (item.samples * 1_000) / u64::from(audio::SAMPLE_RATE),
                            ),
                            width: None,
                            height: None,
                            palette: None,
                            placeholder: None,
                            analysis: Some(item.analysis),
                        })
                        .collect::<Vec<_>>();
                    Ok((audio_info, tags, outputs))
                })
                .await?;
                Ok(JobResult {
                    job_id: job_id.to_owned(),
                    status: JobStatus::Completed,
                    input: InputResult {
                        bytes: downloaded.bytes,
                        sha256: downloaded.sha256,
                        crc32: downloaded.crc32,
                        audio_info: Some(audio_info),
                        image_info: None,
                    },
                    outputs,
                    discarded_outputs: Vec::new(),
                    source_metadata: Some(tags.metadata),
                    embedded_pictures: Vec::new(),
                    skipped_pictures: 0,
                    embedded_cue: None,
                    audio_duration_ms: None,
                })
            }
        }
    }

    /// Encode every audio target, one decode per distinct range shared by its bitrates.
    async fn encode_audio(
        &self,
        input: &Path,
        file_bytes: u64,
        ranges: &[RangeSpec],
        targets: &[AudioTarget<'_>],
        allow_embedded_cue: bool,
        cancel: &Arc<AtomicBool>,
    ) -> Result<AudioOutcome, AppError> {
        let input = input.to_path_buf();
        let ranges = ranges.to_vec();
        let variants: Vec<(usize, u16, PathBuf)> = targets
            .iter()
            .map(|target| (target.range, target.bitrate_kbps, target.path.clone()))
            .collect();
        let limits = Limits {
            workers: self.config.audio_workers,
            max_source_ms: self
                .config
                .max_audio_duration
                .map(|duration| duration.as_millis() as u64),
        };
        let cancel = cancel.clone();
        blocking(move || {
            let mut source = audio::Input::open(&input)?;
            let sample_rate = source.sample_rate();
            let duration_ms = source.duration_ms();
            let audio_info = source.audio_info(file_bytes);
            let tags = source.tags();
            if allow_embedded_cue && let Some(cue) = tags.embedded_cue.clone() {
                return Ok(AudioOutcome::CueDetected {
                    cue,
                    duration_ms,
                    tags,
                    audio_info,
                });
            }
            let mut jobs: Vec<Job> = ranges
                .iter()
                .map(|range| Job {
                    range: range.resolve(sample_rate),
                    variants: Vec::new(),
                })
                .collect();
            for (range, bitrate_kbps, path) in variants {
                jobs[range].variants.push(Variant { bitrate_kbps, path });
            }
            Ok(AudioOutcome::Encoded {
                encoded: audio::encode(source, &jobs, &limits, &cancel)?,
                tags,
                audio_info,
            })
        })
        .await
    }

    /// Render one decoded image at every target width, upload the variants and attach the
    /// palette of the image to each.
    async fn render_images(
        &self,
        source: Raster,
        targets: &[ImageTarget<'_>],
        temp: &Path,
        cancel: &Arc<AtomicBool>,
        results: &mut HashMap<usize, OutputResult>,
    ) -> Result<(), AppError> {
        let specs: Vec<(u32, u8)> = targets
            .iter()
            .map(|target| (u32::from(target.width), target.quality))
            .collect();
        let cancel = cancel.clone();
        let (rendition, palette, placeholder) = blocking(move || {
            let rendition =
                image::render(source, &specs, IMAGE_FORMAT, ResizeSpace::Linear, &cancel)?;
            let palette = image::palette(&rendition.thumbnail);
            let placeholder = image::placeholder(&rendition.thumbnail);
            Ok((rendition, palette, placeholder))
        })
        .await?;
        for (target, rendered) in targets.iter().zip(rendition.outputs) {
            let path = temp.join(format!(
                "output-{}.{}",
                target.position,
                IMAGE_FORMAT.extension()
            ));
            tokio::fs::write(&path, &rendered.data)
                .await
                .map_err(|error| AppError::Internal(error.to_string()))?;
            let mut uploaded = self
                .upload_output(
                    &target.name,
                    &path,
                    target.output,
                    IMAGE_FORMAT.content_type(),
                    None,
                )
                .await?;
            remove(&path).await?;
            uploaded.width = Some(u64::from(rendered.width));
            uploaded.height = Some(u64::from(rendered.height));
            uploaded.palette = Some(palette.clone());
            uploaded.placeholder = Some(placeholder.clone());
            results.insert(target.position, uploaded);
        }
        Ok(())
    }

    async fn upload_output(
        &self,
        name: &str,
        path: &Path,
        output: &OutputObject,
        default_content_type: &str,
        duration_ms: Option<u64>,
    ) -> Result<OutputResult, AppError> {
        let content_type = output
            .content_type
            .as_deref()
            .unwrap_or(default_content_type);
        let transfer = http_io::upload(
            &self.client,
            &output.url,
            path,
            content_type,
            self.config.max_output_bytes,
        )
        .await?;
        Ok(OutputResult {
            name: name.to_owned(),
            bytes: transfer.bytes,
            content_type: content_type.to_owned(),
            sha256: transfer.sha256,
            crc32: transfer.crc32,
            duration_ms,
            width: None,
            height: None,
            palette: None,
            placeholder: None,
            analysis: None,
        })
    }
}

/// Sets its flag when dropped, which is how a timed-out job reaches its blocking work.
#[derive(Default)]
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// Run media work on the blocking pool; its errors are media errors.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, AppError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| AppError::Internal(format!("media task failed: {error}")))?
        .map_err(AppError::Media)
}

async fn remove(path: &Path) -> Result<(), AppError> {
    tokio::fs::remove_file(path)
        .await
        .map_err(|error| AppError::Internal(error.to_string()))
}

fn audio_content_type(codec: AudioCodec) -> &'static str {
    match codec {
        AudioCodec::Opus => "audio/webm; codecs=opus",
    }
}

/// A section of the source as the request names it, resolved once the sample rate is known.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RangeSpec {
    Whole,
    Frames {
        start: u64,
        end: Option<u64>,
        time_base: u16,
        prepend: u64,
        append: u64,
    },
    Milliseconds {
        start: u64,
        end: Option<u64>,
    },
}

impl RangeSpec {
    fn resolve(self, sample_rate: u32) -> Option<Range> {
        match self {
            Self::Whole => None,
            Self::Frames {
                start,
                end,
                time_base,
                prepend,
                append,
            } => Some(Range::from_frames(
                sample_rate,
                time_base,
                start,
                end,
                prepend,
                append,
            )),
            Self::Milliseconds { start, end } => {
                Some(Range::from_milliseconds(sample_rate, start, end))
            }
        }
    }
}

struct AudioTarget<'a> {
    position: usize,
    name: String,
    codec: AudioCodec,
    bitrate_kbps: u16,
    output: &'a OutputObject,
    /// Index into [`Plan::ranges`].
    range: usize,
    path: PathBuf,
}

#[derive(Clone)]
struct ImageTarget<'a> {
    position: usize,
    name: String,
    width: u16,
    quality: u8,
    /// The embedded picture it renders; 0 for the input itself.
    picture: u8,
    optional: bool,
    output: &'a OutputObject,
}

/// An embedded picture to upload as the file stores it.
struct PictureTarget<'a> {
    position: usize,
    name: String,
    picture: u8,
    output: &'a OutputObject,
}

/// Every output of a request, grouped by the work that produces it. Positions keep the
/// request's output order in the result.
struct Plan<'a> {
    outputs: usize,
    ranges: Vec<RangeSpec>,
    audio: Vec<AudioTarget<'a>>,
    input_images: Vec<ImageTarget<'a>>,
    embedded_images: Vec<ImageTarget<'a>>,
    pictures: Vec<PictureTarget<'a>>,
}

impl<'a> Plan<'a> {
    fn new(operation: &'a Operation, temp: &Path) -> Self {
        let mut plan = Self {
            outputs: 0,
            ranges: Vec::new(),
            audio: Vec::new(),
            input_images: Vec::new(),
            embedded_images: Vec::new(),
            pictures: Vec::new(),
        };
        let add_audio = |plan: &mut Self,
                         name: String,
                         codec: AudioCodec,
                         bitrate_kbps: u16,
                         range: RangeSpec,
                         output: &'a OutputObject| {
            let range = match plan.ranges.iter().position(|known| *known == range) {
                Some(index) => index,
                None => {
                    plan.ranges.push(range);
                    plan.ranges.len() - 1
                }
            };
            let position = plan.outputs;
            plan.outputs += 1;
            plan.audio.push(AudioTarget {
                position,
                name,
                codec,
                bitrate_kbps,
                output,
                range,
                path: temp.join(format!("output-{position}.weba")),
            });
        };
        match operation {
            Operation::Batch { outputs, .. } => {
                for spec in outputs {
                    match spec {
                        BatchOutput::Audio {
                            name,
                            codec,
                            bitrate_kbps,
                            start_frame,
                            end_frame,
                            time_base,
                            prepend_silence_frames,
                            append_silence_frames,
                            output,
                        } => {
                            let range =
                                start_frame.map_or(RangeSpec::Whole, |start| RangeSpec::Frames {
                                    start,
                                    end: *end_frame,
                                    time_base: *time_base,
                                    prepend: *prepend_silence_frames,
                                    append: *append_silence_frames,
                                });
                            add_audio(
                                &mut plan,
                                name.clone(),
                                *codec,
                                *bitrate_kbps,
                                range,
                                output,
                            );
                        }
                        BatchOutput::Image {
                            name,
                            width,
                            quality,
                            source,
                            picture,
                            optional,
                            output,
                        } => {
                            let target = ImageTarget {
                                position: plan.outputs,
                                name: name.clone(),
                                width: *width,
                                quality: *quality,
                                picture: *picture,
                                optional: *optional,
                                output,
                            };
                            plan.outputs += 1;
                            match source {
                                ImageSource::Input => plan.input_images.push(target),
                                ImageSource::EmbeddedArtwork => plan.embedded_images.push(target),
                            }
                        }
                        BatchOutput::Picture {
                            name,
                            picture,
                            output,
                        } => {
                            plan.pictures.push(PictureTarget {
                                position: plan.outputs,
                                name: name.clone(),
                                picture: *picture,
                                output,
                            });
                            plan.outputs += 1;
                        }
                    }
                }
            }
            Operation::Audio {
                codec,
                bitrate_kbps,
                output,
            } => add_audio(
                &mut plan,
                "audio".to_owned(),
                *codec,
                *bitrate_kbps,
                RangeSpec::Whole,
                output,
            ),
            Operation::Image { outputs, quality } => {
                for spec in outputs {
                    plan.input_images.push(ImageTarget {
                        position: plan.outputs,
                        name: spec.name.clone(),
                        width: spec.width,
                        quality: *quality,
                        picture: 0,
                        optional: false,
                        output: &spec.output,
                    });
                    plan.outputs += 1;
                }
            }
            Operation::CueSplit {
                codec,
                bitrate_kbps,
                tracks,
            } => {
                for track in tracks {
                    add_audio(
                        &mut plan,
                        format!("track-{}", track.index),
                        *codec,
                        *bitrate_kbps,
                        RangeSpec::Milliseconds {
                            start: track.start_ms,
                            end: track.end_ms,
                        },
                        &track.output,
                    );
                }
            }
            Operation::Inspect { .. } => {}
        }
        plan
    }
}

fn fingerprint(request: &JobRequest) -> Result<u64, AppError> {
    let mut canonical = request.clone();
    strip_url_credentials(&mut canonical.input.url);
    if let Some(callback) = &mut canonical.callback_url {
        strip_url_credentials(callback);
    }
    match &mut canonical.operation {
        Operation::Batch { outputs, .. } => {
            for output in outputs {
                let destination = match output {
                    BatchOutput::Audio { output, .. }
                    | BatchOutput::Image { output, .. }
                    | BatchOutput::Picture { output, .. } => output,
                };
                strip_url_credentials(&mut destination.url);
            }
        }
        Operation::Audio { output, .. } => strip_url_credentials(&mut output.url),
        Operation::Image { outputs, .. } => {
            for output in outputs {
                strip_url_credentials(&mut output.output.url);
            }
        }
        Operation::CueSplit { tracks, .. } => {
            for track in tracks {
                strip_url_credentials(&mut track.output.url);
            }
        }
        Operation::Inspect { .. } => {}
    }
    let bytes = serde_json::to_vec(&canonical).map_err(|e| AppError::Internal(e.to_string()))?;
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    Ok(hasher.finish())
}

fn strip_url_credentials(url: &mut url::Url) {
    url.set_query(None);
    url.set_fragment(None);
}

// The tests serve media over a local axum server, which only the server feature links.
#[cfg(all(test, feature = "server"))]
mod tests;

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    crate::http_io::hex_digest(&Sha256::digest(bytes))
}

/// Whether a picture's declared type can name a stored image. Anything else is stored untyped.
fn is_image_media_type(media_type: &str) -> bool {
    media_type.len() <= 64
        && media_type.strip_prefix("image/").is_some_and(|subtype| {
            !subtype.is_empty()
                && subtype
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"+-.".contains(&byte))
        })
}
