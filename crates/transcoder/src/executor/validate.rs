//! Request validation. Everything a job may ask for is checked here before any I/O.

use std::collections::HashSet;

use crate::{
    contract::{
        BatchOutput, ImageSource, InspectAudioRange, InspectKind, JobRequest, Operation,
        OutputObject,
    },
    error::AppError,
    http_io,
};

// `tools/contracts/src/shared-values.test.ts` keeps these the same as what the API asks for.

/// Maximum embedded pictures per request.
pub(crate) const MAX_PICTURES: u8 = 48;

/// Maximum outputs and analysis ranges per request.
const MAX_OUTPUTS: usize = 512;
const MAX_INSPECT_RANGES: usize = 256;

/// CD frames per second (time base for CUE frame ranges).
const TIME_BASE: u16 = 75;

/// Maximum combined leading and trailing silence per track, in seconds.
const MAX_SILENCE_SECONDS: u64 = 60;

// Resource and codec limits are independent of the presets chosen by the API.
const MAX_IMAGE_WIDTH: u16 = 16_384;

// libopus documents 500..=512000 bits/s, and requests use whole kbps.
const MAX_OPUS_KBPS: u16 = 512;

pub fn validate_job(request: &JobRequest, allow_http_localhost: bool) -> Result<(), AppError> {
    if request.job_id.is_empty()
        || request.job_id.len() > 128
        || !request
            .job_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "-_:.".contains(character))
    {
        return Err(AppError::Invalid(
            "job_id must be 1-128 safe ASCII characters".into(),
        ));
    }
    http_io::validate_signed_url(&request.input.url, allow_http_localhost)?;
    if request
        .input
        .expected_sha256
        .as_ref()
        .is_some_and(|digest| !valid_sha256(digest))
    {
        return Err(AppError::Invalid(
            "expected_sha256 must be exactly 64 hexadecimal characters".into(),
        ));
    }
    if let Some(url) = &request.callback_url {
        http_io::validate_signed_url(url, allow_http_localhost)?;
    }
    match &request.operation {
        Operation::Batch { outputs, .. } => validate_batch_outputs(outputs, allow_http_localhost)?,
        Operation::Inspect { kind, ranges } => validate_inspect(*kind, ranges)?,
    }
    Ok(())
}

fn validate_inspect(kind: InspectKind, ranges: &[InspectAudioRange]) -> Result<(), AppError> {
    match kind {
        InspectKind::Image => {
            if !ranges.is_empty() {
                return Err(AppError::Invalid(
                    "inspect image does not accept ranges".into(),
                ));
            }
            Ok(())
        }
        InspectKind::Audio => validate_inspect_ranges(ranges),
    }
}

fn validate_inspect_ranges(ranges: &[InspectAudioRange]) -> Result<(), AppError> {
    if ranges.is_empty() || ranges.len() > MAX_INSPECT_RANGES {
        return Err(AppError::Invalid(format!(
            "inspect audio needs 1-{MAX_INSPECT_RANGES} ranges"
        )));
    }
    let mut names = HashSet::new();
    for range in ranges {
        if range.name.is_empty() || range.name.len() > 128 {
            return Err(AppError::Invalid("output name must be 1-128 bytes".into()));
        }
        if !names.insert(range.name.as_str()) {
            return Err(AppError::Invalid(format!(
                "duplicate output name '{}'",
                range.name
            )));
        }
        if range.time_base == 0 {
            return Err(AppError::Invalid("time_base must be positive".into()));
        }
        if let Some(end) = range.end_frame {
            let start = range.start_frame.unwrap_or(0);
            if end <= start {
                return Err(AppError::Invalid(
                    "end_frame must exceed start_frame".into(),
                ));
            }
        }
    }
    Ok(())
}

fn validate_batch_outputs(
    outputs: &[BatchOutput],
    allow_http_localhost: bool,
) -> Result<(), AppError> {
    if outputs.is_empty() || outputs.len() > MAX_OUTPUTS {
        return Err(AppError::Invalid(format!(
            "batch needs 1-{MAX_OUTPUTS} outputs"
        )));
    }
    let mut names = HashSet::new();
    for output in outputs {
        let (name, destination) = match output {
            BatchOutput::Audio {
                name,
                bitrate_kbps,
                start_frame,
                end_frame,
                time_base,
                prepend_silence_frames,
                append_silence_frames,
                output,
                ..
            } => {
                validate_bitrate(*bitrate_kbps)?;
                if *time_base != TIME_BASE {
                    return Err(AppError::Invalid(format!(
                        "audio time_base must be {TIME_BASE}"
                    )));
                }
                if prepend_silence_frames.saturating_add(*append_silence_frames)
                    > u64::from(TIME_BASE) * MAX_SILENCE_SECONDS
                {
                    return Err(AppError::Invalid(format!(
                        "combined generated silence must not exceed {MAX_SILENCE_SECONDS} seconds"
                    )));
                }
                if end_frame.is_some() && start_frame.is_none() {
                    return Err(AppError::Invalid(
                        "audio range end requires a range start".into(),
                    ));
                }
                if start_frame
                    .zip(*end_frame)
                    .is_some_and(|(start, end)| end <= start)
                {
                    return Err(AppError::Invalid(
                        "audio range end must be after its start".into(),
                    ));
                }
                (name, output)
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
                validate_width(*width)?;
                validate_quality(*quality)?;
                if *optional != (*source == ImageSource::EmbeddedArtwork) {
                    return Err(AppError::Invalid(
                        "only embedded artwork image outputs may be optional".into(),
                    ));
                }
                if *source == ImageSource::Input && *picture != 0 {
                    return Err(AppError::Invalid(
                        "only embedded artwork image outputs name a picture".into(),
                    ));
                }
                validate_picture(*picture)?;
                (name, output)
            }
            BatchOutput::Picture {
                name,
                picture,
                output,
            } => {
                validate_picture(*picture)?;
                (name, output)
            }
        };
        if name.is_empty() || name.len() > 128 {
            return Err(AppError::Invalid("batch output name is invalid".into()));
        }
        if !names.insert(name) {
            return Err(AppError::Invalid(
                "batch output names must be unique".into(),
            ));
        }
        validate_output(destination, allow_http_localhost)?;
    }
    Ok(())
}

fn validate_picture(picture: u8) -> Result<(), AppError> {
    if picture >= MAX_PICTURES {
        return Err(AppError::Invalid(format!(
            "picture must be 0-{}",
            MAX_PICTURES - 1
        )));
    }
    Ok(())
}

fn validate_bitrate(value: u16) -> Result<(), AppError> {
    if !(1..=MAX_OPUS_KBPS).contains(&value) {
        return Err(AppError::Invalid(format!(
            "Opus bitrate must be 1-{MAX_OPUS_KBPS} kbps"
        )));
    }
    Ok(())
}

fn validate_width(width: u16) -> Result<(), AppError> {
    if !(1..=MAX_IMAGE_WIDTH).contains(&width) {
        return Err(AppError::Invalid(format!(
            "image width must be 1-{MAX_IMAGE_WIDTH} pixels"
        )));
    }
    Ok(())
}

fn validate_quality(quality: u8) -> Result<(), AppError> {
    if !(1..=100).contains(&quality) {
        return Err(AppError::Invalid("AVIF quality must be 1-100".into()));
    }
    Ok(())
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_output(output: &OutputObject, allow_http_localhost: bool) -> Result<(), AppError> {
    http_io::validate_signed_url(&output.url, allow_http_localhost)?;
    if output
        .content_type
        .as_ref()
        .is_some_and(|value| value.len() > 128 || value.contains(['\r', '\n']))
    {
        return Err(AppError::Invalid("invalid output content_type".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use url::Url;

    use super::*;
    use crate::contract::{AudioCodec, InputObject};

    fn output(path: &str) -> OutputObject {
        OutputObject {
            url: Url::parse(&format!("https://r2.example.test/{path}?signature=secret")).unwrap(),
            content_type: None,
        }
    }

    fn request(operation: Operation) -> JobRequest {
        JobRequest {
            job_id: "job_01HX".into(),
            input: InputObject {
                url: Url::parse("https://r2.example.test/input?signature=secret").unwrap(),
                expected_size_bytes: None,
                expected_sha256: None,
            },
            operation,
            callback_url: None,
        }
    }

    #[test]
    fn image_limits_are_independent_of_presets() {
        let check = |widths: Vec<u16>| {
            let outputs = widths
                .into_iter()
                .map(|width| BatchOutput::Image {
                    name: format!("w{width}"),
                    width,
                    quality: 80,
                    source: ImageSource::Input,
                    picture: 0,
                    optional: false,
                    output: output(&format!("{width}.avif")),
                })
                .collect();
            validate_job(
                &request(Operation::Batch {
                    outputs,
                    allow_embedded_cue: false,
                }),
                false,
            )
        };
        assert!(check(vec![1, 320, 640, 960, 1024, 16_384]).is_ok());
        assert!(check((1..=16).collect()).is_ok());
        for widths in [vec![], vec![0], vec![16_385], vec![960, 960]] {
            assert!(check(widths).is_err());
        }
        for quality in [0, 101] {
            assert!(validate_quality(quality).is_err());
        }
    }

    #[test]
    fn opus_bitrate_limits_are_independent_of_presets() {
        for bitrate in [1, 128, 256, 512] {
            assert!(validate_bitrate(bitrate).is_ok());
        }
        for bitrate in [0, 513, u16::MAX] {
            assert!(validate_bitrate(bitrate).is_err());
        }
    }

    #[test]
    fn rejects_command_like_job_ids() {
        let mut job = request(Operation::Batch {
            outputs: vec![BatchOutput::Image {
                name: "bad".into(),
                width: 100,
                quality: 85,
                source: ImageSource::Input,
                picture: 0,
                optional: false,
                output: output("bad.avif"),
            }],
            allow_embedded_cue: false,
        });
        job.job_id = "../../shell;rm".into();
        assert!(validate_job(&job, false).is_err());
    }

    #[test]
    fn signed_urls_require_https() {
        let url = Url::parse("http://storage.example.test/input").unwrap();
        assert!(http_io::validate_signed_url(&url, false).is_err());
        let localhost = Url::parse("http://127.0.0.1:9000/input").unwrap();
        assert!(http_io::validate_signed_url(&localhost, true).is_ok());
    }

    #[test]
    fn validates_expected_input_digest() {
        let mut job = request(Operation::Batch {
            outputs: vec![BatchOutput::Audio {
                name: "audio".into(),
                codec: AudioCodec::Opus,
                bitrate_kbps: 96,
                start_frame: None,
                end_frame: None,
                time_base: 75,
                prepend_silence_frames: 0,
                append_silence_frames: 0,
                output: output("audio.weba"),
            }],
            allow_embedded_cue: false,
        });
        job.input.expected_sha256 = Some("not-a-digest".into());
        assert!(validate_job(&job, false).is_err());
        job.input.expected_sha256 = Some("A".repeat(64));
        assert!(validate_job(&job, false).is_ok());
    }

    #[test]
    fn accepts_mixed_batch_outputs_and_rejects_duplicate_names() {
        let outputs = vec![
            BatchOutput::Audio {
                name: "track-opus-96".into(),
                codec: AudioCodec::Opus,
                bitrate_kbps: 96,
                start_frame: Some(75),
                end_frame: Some(150),
                time_base: 75,
                prepend_silence_frames: 10,
                append_silence_frames: 20,
                output: output("track.weba"),
            },
            BatchOutput::Image {
                name: "cover-960".into(),
                width: 960,
                quality: 85,
                source: ImageSource::Input,
                picture: 0,
                optional: false,
                output: output("cover.avif"),
            },
        ];
        assert!(
            validate_job(
                &request(Operation::Batch {
                    outputs,
                    allow_embedded_cue: false
                }),
                false
            )
            .is_ok(),
            "mixed batches should be accepted"
        );

        let duplicate = vec![
            BatchOutput::Audio {
                name: "same".into(),
                codec: AudioCodec::Opus,
                bitrate_kbps: 96,
                start_frame: None,
                end_frame: None,
                time_base: 75,
                prepend_silence_frames: 0,
                append_silence_frames: 0,
                output: output("one.weba"),
            },
            BatchOutput::Image {
                name: "same".into(),
                width: 480,
                quality: 85,
                source: ImageSource::Input,
                picture: 0,
                optional: false,
                output: output("two.avif"),
            },
        ];
        assert!(
            validate_job(
                &request(Operation::Batch {
                    outputs: duplicate,
                    allow_embedded_cue: false
                }),
                false
            )
            .is_err()
        );
    }
}
