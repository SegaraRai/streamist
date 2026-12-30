//! Executor tests against a local HTTP server, with inputs generated in memory.

use std::{collections::HashMap, io::Cursor, sync::Arc};

use axum::{
    Router,
    body::Bytes,
    extract::{Path as UrlPath, State},
    http::{HeaderMap, StatusCode},
    routing::{get, put},
};
use url::Url;

use super::*;
use crate::contract::InputObject;

/// An uploaded body and its content type, by object id.
type Uploads = HashMap<String, (String, Vec<u8>)>;

#[derive(Clone, Default)]
struct Storage {
    input: Arc<std::sync::Mutex<Vec<u8>>>,
    uploads: Arc<std::sync::Mutex<Uploads>>,
}

impl Storage {
    fn upload(&self, id: &str) -> (String, Vec<u8>) {
        self.uploads.lock().unwrap()[id].clone()
    }

    fn count(&self) -> usize {
        self.uploads.lock().unwrap().len()
    }
}

async fn serve_input(State(storage): State<Storage>) -> Bytes {
    Bytes::from(storage.input.lock().unwrap().clone())
}

async fn accept_output(
    State(storage): State<Storage>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
    body: Bytes,
) -> StatusCode {
    assert!(!body.is_empty());
    let content_type = headers
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    storage
        .uploads
        .lock()
        .unwrap()
        .insert(id, (content_type, body.to_vec()));
    StatusCode::OK
}

struct Server {
    address: std::net::SocketAddr,
    storage: Storage,
    task: tokio::task::JoinHandle<()>,
}

impl Server {
    async fn start(input: Vec<u8>) -> Self {
        let storage = Storage::default();
        *storage.input.lock().unwrap() = input;
        let app = Router::new()
            .route("/input", get(serve_input))
            .route("/output/{id}", put(accept_output))
            .with_state(storage.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        Self {
            address,
            storage,
            task,
        }
    }

    fn output(&self, id: &str) -> OutputObject {
        OutputObject {
            url: Url::parse(&format!("http://{}/output/{id}", self.address)).unwrap(),
            content_type: None,
        }
    }

    fn request(&self, job_id: &str, operation: Operation) -> JobRequest {
        JobRequest {
            job_id: job_id.into(),
            input: InputObject {
                url: Url::parse(&format!("http://{}/input", self.address)).unwrap(),
                expected_size_bytes: None,
                expected_sha256: None,
            },
            operation,
            callback_url: None,
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn config() -> Config {
    Config {
        release_id: "test".to_owned(),
        bind_addr: "127.0.0.1:8080".parse().unwrap(),
        concurrency: 1,
        max_input_bytes: 64 * 1024 * 1024,
        max_output_bytes: 64 * 1024 * 1024,
        max_duration: std::time::Duration::from_secs(60),
        max_idempotency_entries: 10,
        allow_http_localhost: true,
        audio_workers: None,
        max_audio_duration: None,
    }
}

/// A 16-bit stereo WAV of a 440 Hz tone.
fn sine_wav(seconds: f64, sample_rate: u32) -> Vec<u8> {
    let frames = (seconds * f64::from(sample_rate)) as u32;
    let data_bytes = frames * 4;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * 4).to_le_bytes());
    wav.extend_from_slice(&4u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for frame in 0..frames {
        let phase = f64::from(frame) * 440.0 * std::f64::consts::TAU / f64::from(sample_rate);
        let sample = ((phase.sin() * 0.5) * f64::from(i16::MAX)) as i16;
        wav.extend_from_slice(&sample.to_le_bytes());
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

fn audio_output(name: &str, bitrate_kbps: u16, output: OutputObject) -> BatchOutput {
    BatchOutput::Audio {
        name: name.into(),
        codec: AudioCodec::Opus,
        bitrate_kbps,
        start_frame: None,
        end_frame: None,
        time_base: 75,
        prepend_silence_frames: 0,
        append_silence_frames: 0,
        output,
    }
}

fn contains(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|window| window == needle)
}

#[test]
fn detects_special_audio_containers_with_and_without_leading_tags() {
    use streamist_media::audio::Container;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("input");
    for (magic, expected) in [
        (b"wvpk", Container::WavPack),
        (b"MAC ", Container::Ape),
        (b"tBaK", Container::Tak),
        (b"TTA1", Container::Tta),
    ] {
        for prefix in [b"".as_slice(), b"ID3\x03\0\0\0\0\0\x02xy"] {
            std::fs::write(&path, [prefix, magic].concat()).unwrap();
            assert_eq!(Container::detect(&path).unwrap(), expected);
        }
    }
}

#[tokio::test]
async fn metadata_and_encoding_share_the_probed_wav() {
    // ID3v2.3 with one TIT2 frame, followed by a quarter-second WAV.
    let mut wav = b"ID3\x03\0\0\0\0\0\x10TIT2\0\0\0\x06\0\0\0Album".to_vec();
    wav.extend(sine_wav(0.25, 48_000));
    let server = Server::start(wav).await;
    let executor = Executor::new(Config {
        max_audio_duration: Some(std::time::Duration::from_secs(1)),
        ..config()
    })
    .unwrap();
    let request = server.request(
        "tagged-wav",
        Operation::Batch {
            outputs: vec![audio_output("track", 128, server.output("track"))],
            allow_embedded_cue: false,
        },
    );
    let result = executor.execute(request).await.unwrap();
    assert_eq!(
        result.source_metadata.unwrap().title.as_deref(),
        Some("Album")
    );
    assert_eq!(result.outputs[0].duration_ms, Some(250));
}

#[tokio::test]
async fn detects_embedded_cue_without_encoding_then_encodes_replanned_job() {
    let cue = b"FILE \"disc.wav\" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n";
    let mut txxx = vec![0x03];
    txxx.extend_from_slice(b"CUESHEET\0");
    txxx.extend_from_slice(cue);
    let mut frame = b"TXXX".to_vec();
    frame.extend((txxx.len() as u32).to_be_bytes());
    frame.extend([0, 0]);
    frame.extend(txxx);
    let size = frame.len() as u32;
    let mut wav = b"ID3\x03\0\0".to_vec();
    wav.extend(
        (0..4)
            .rev()
            .map(|shift| ((size >> (7 * shift)) & 0x7f) as u8),
    );
    wav.extend(frame);
    wav.extend(sine_wav(0.25, 48_000));

    let server = Server::start(wav).await;
    let executor = Executor::new(config()).unwrap();
    let probe = executor
        .execute(server.request(
            "embedded-cue",
            Operation::Batch {
                outputs: vec![audio_output("track", 96, server.output("track"))],
                allow_embedded_cue: true,
            },
        ))
        .await
        .unwrap();
    assert!(matches!(probe.status, JobStatus::CueDetected));
    assert!(probe.outputs.is_empty());
    assert_eq!(
        probe.embedded_cue.as_deref(),
        Some(streamist_media::encode_base64(cue).as_str())
    );
    assert_eq!(probe.audio_duration_ms, Some(250));
    assert_eq!(server.storage.count(), 0);

    // The replanned job reuses the same job_id without hitting an idempotency conflict.
    let encoded = executor
        .execute(server.request(
            "embedded-cue",
            Operation::Batch {
                outputs: vec![audio_output("track-1", 96, server.output("track-1"))],
                allow_embedded_cue: false,
            },
        ))
        .await
        .unwrap();
    assert!(matches!(encoded.status, JobStatus::Completed));
    assert_eq!(encoded.outputs.len(), 1);
    assert_eq!(server.storage.count(), 1);
}

#[tokio::test]
async fn twelve_output_batch_downloads_input_once_and_replays_results() {
    let server = Server::start(sine_wav(0.1, 44_100)).await;
    let executor = Executor::new(config()).unwrap();
    let outputs = (0..12)
        .map(|index| {
            audio_output(
                &format!("output-{index}"),
                96,
                server.output(&index.to_string()),
            )
        })
        .collect();
    let request = server.request(
        "batch-12-output",
        Operation::Batch {
            outputs,
            allow_embedded_cue: false,
        },
    );
    let result = executor.execute(request.clone()).await.unwrap();
    let replayed_after_response_loss = executor.execute(request).await.unwrap();

    assert_eq!(result.outputs.len(), 12);
    assert_eq!(replayed_after_response_loss.outputs.len(), 12);
    assert_eq!(server.storage.count(), 12);
    assert_eq!(executor.io_counts.downloads.load(Ordering::Relaxed), 1);
    assert!(result.source_metadata.is_some());
}

#[tokio::test]
async fn frame_ranges_add_directive_silence_to_every_bitrate() {
    let server = Server::start(sine_wav(2.0, 44_100)).await;
    let executor = Executor::new(config()).unwrap();
    let ranged = |name: &str, bitrate_kbps, start, end, prepend, append| BatchOutput::Audio {
        name: name.into(),
        codec: AudioCodec::Opus,
        bitrate_kbps,
        start_frame: Some(start),
        end_frame: end,
        time_base: 75,
        prepend_silence_frames: prepend,
        append_silence_frames: append,
        output: server.output(name),
    };
    let outputs = vec![
        ranged("second-96", 96, 75, Some(150), 15, 30),
        ranged("second-192", 192, 75, Some(150), 15, 30),
        ranged("padded", 96, 0, Some(75), 75, 75),
        ranged("tail", 96, 120, None, 0, 0),
    ];
    let result = executor
        .execute(server.request(
            "frame-ranges",
            Operation::Batch {
                outputs,
                allow_embedded_cue: false,
            },
        ))
        .await
        .unwrap();
    let durations: Vec<u64> = result
        .outputs
        .iter()
        .map(|output| output.duration_ms.unwrap())
        .collect();
    // 1 s of audio, 0.2 s before and 0.4 s after it.
    assert!((1_590..=1_620).contains(&durations[0]), "{durations:?}");
    assert_eq!(durations[0], durations[1]);
    assert!((2_990..=3_010).contains(&durations[2]), "{durations:?}");
    assert!((390..=410).contains(&durations[3]), "{durations:?}");

    // Each range is analysed once, on its first output.
    let analysed: Vec<bool> = result
        .outputs
        .iter()
        .map(|output| output.analysis.is_some())
        .collect();
    assert_eq!(analysed, [true, false, true, true]);
    let second = result.outputs[0].analysis.as_ref().unwrap();
    let padded = result.outputs[2].analysis.as_ref().unwrap();
    let tail = result.outputs[3].analysis.as_ref().unwrap();
    // A 440 Hz tone at -6 dBFS on both channels measures about -6.7 LUFS: K-weighting gains
    // the 0.691 dB that the BS.1770 offset takes away only near 1 kHz. Gating blocks that
    // straddle the added silence pull the integrated value lower still.
    let momentary = second.loudness.max_momentary_lufs.unwrap();
    assert!((-7.0..=-6.4).contains(&momentary), "{momentary}");
    let loudness = second.loudness.integrated_lufs.unwrap();
    assert!((-8.5..=-6.4).contains(&loudness), "{loudness}");
    assert!(second.signal.mono);
    assert_eq!(
        (second.signal.sample_rate, second.signal.channels),
        (44_100, 2)
    );
    // The tone repeats exactly every second, so only ranges of other lengths hash apart.
    assert_eq!(second.signal.pcm_sha256, padded.signal.pcm_sha256);
    assert_ne!(second.signal.pcm_sha256, tail.signal.pcm_sha256);
    // The `hash` command reproduces them from the file.
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(file.path(), sine_wav(2.0, 44_100)).unwrap();
    let hashed = crate::hash::hash_file(file.path(), &[(75, Some(150)), (120, None)]).unwrap();
    assert_eq!(
        hashed.pcm_sha256,
        [&*second.signal.pcm_sha256, &*tail.signal.pcm_sha256]
    );
    // The padded range starts with one second of directive silence.
    let start = padded.silence.audible_start_ms.unwrap();
    assert!((990..=1_010).contains(&start), "{start}");
}

#[tokio::test]
async fn opus_output_is_deterministic_unbranded_webm() {
    let server = Server::start(sine_wav(1.0, 48_000)).await;
    let executor = Executor::new(config()).unwrap();
    for (job_id, id) in [("first", "a"), ("second", "b")] {
        let result = executor
            .execute(server.request(
                job_id,
                Operation::Batch {
                    outputs: vec![BatchOutput::Audio {
                        name: "audio".into(),
                        codec: AudioCodec::Opus,
                        bitrate_kbps: 96,
                        start_frame: None,
                        end_frame: None,
                        time_base: 75,
                        prepend_silence_frames: 0,
                        append_silence_frames: 0,
                        output: server.output(id),
                    }],
                    allow_embedded_cue: false,
                },
            ))
            .await
            .unwrap();
        assert_eq!(result.outputs[0].content_type, "audio/webm; codecs=opus");
        assert!((990..=1_010).contains(&result.outputs[0].duration_ms.unwrap()));
    }
    let (content_type, first) = server.storage.upload("a");
    let (_, second) = server.storage.upload("b");
    assert_eq!(content_type, "audio/webm; codecs=opus");
    assert_eq!(
        first, second,
        "identical inputs must not acquire random UIDs or timestamps"
    );
    assert!(first.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]));
    assert!(contains(&first, b"webm"));
    assert!(contains(&first, b"OpusHead"));
    for brand in [&b"FFmpeg"[..], b"Lavf", b"Lavc"] {
        assert!(!contains(&first, brand));
    }
}

#[tokio::test]
async fn audio_length_limit_rejects_long_sources() {
    let server = Server::start(sine_wav(2.0, 44_100)).await;
    let executor = Executor::new(Config {
        max_audio_duration: Some(std::time::Duration::from_secs(1)),
        ..config()
    })
    .unwrap();
    let error = executor
        .execute(server.request(
            "too-long",
            Operation::Batch {
                outputs: vec![BatchOutput::Audio {
                    name: "audio".into(),
                    codec: AudioCodec::Opus,
                    bitrate_kbps: 96,
                    start_frame: None,
                    end_frame: None,
                    time_base: 75,
                    prepend_silence_frames: 0,
                    append_silence_frames: 0,
                    output: server.output("audio"),
                }],
                allow_embedded_cue: false,
            },
        ))
        .await
        .unwrap_err();
    assert!(matches!(error, AppError::Media(_)), "{error}");
    assert_eq!(server.storage.count(), 0);
}

fn png(width: u32, height: u32) -> Vec<u8> {
    let image = ::image::RgbaImage::from_fn(width, height, |x, _| {
        if x < width / 2 {
            ::image::Rgba([220, 40, 40, 255])
        } else {
            ::image::Rgba([40, 40, 220, 255])
        }
    });
    let mut bytes = Cursor::new(Vec::new());
    image
        .write_to(&mut bytes, ::image::ImageFormat::Png)
        .unwrap();
    bytes.into_inner()
}

#[tokio::test]
async fn renders_non_preset_image_width() {
    let server = Server::start(png(1000, 500)).await;
    let executor = Executor::new(config()).unwrap();
    let result = executor
        .execute(server.request(
            "custom-width",
            Operation::Batch {
                outputs: vec![BatchOutput::Image {
                    name: "custom".into(),
                    width: 960,
                    quality: 80,
                    source: ImageSource::Input,
                    picture: 0,
                    optional: false,
                    output: server.output("custom"),
                }],
                allow_embedded_cue: false,
            },
        ))
        .await
        .unwrap();
    assert_eq!(result.outputs[0].width, Some(960));
    assert_eq!(result.outputs[0].height, Some(480));
}

#[tokio::test]
async fn image_batch_renders_avif_variants_and_discards_missing_artwork() {
    let server = Server::start(png(600, 300)).await;
    let executor = Executor::new(config()).unwrap();
    let image = |name: &str, width, source, optional| BatchOutput::Image {
        name: name.into(),
        width,
        quality: 80,
        source,
        picture: 0,
        optional,
        output: server.output(name),
    };
    let outputs = vec![
        image("w80", 80, ImageSource::Input, false),
        image("art-80", 80, ImageSource::EmbeddedArtwork, true),
        image("w1280", 1280, ImageSource::Input, false),
        image("w480", 480, ImageSource::Input, false),
    ];
    let result = executor
        .execute(server.request(
            "images",
            Operation::Batch {
                outputs,
                allow_embedded_cue: false,
            },
        ))
        .await
        .unwrap();
    let sizes: Vec<_> = result
        .outputs
        .iter()
        .map(|output| {
            (
                output.name.as_str(),
                output.width.unwrap(),
                output.height.unwrap(),
            )
        })
        .collect();
    // Never enlarged; the request order is kept.
    assert_eq!(
        sizes,
        [("w80", 80, 40), ("w1280", 600, 300), ("w480", 480, 240)]
    );
    assert_eq!(result.discarded_outputs, ["art-80"]);
    for output in &result.outputs {
        assert_eq!(output.content_type, "image/avif");
        let palette = output.palette.as_ref().unwrap();
        // Resampling blends a few edge pixels; the two halves still dominate.
        let mut populations: Vec<f64> = palette.swatches.iter().map(|s| s.population).collect();
        populations.sort_by(|a, b| b.total_cmp(a));
        assert!(populations[1] > 0.4, "{populations:?}");
        let (_, bytes) = server.storage.upload(&output.name);
        assert_eq!(&bytes[4..12], b"ftypavif");
    }
}

/// An ID3v2.3 tag holding `pictures` of the given ID3 picture types, before a stand-in for audio.
fn tagged_with_pictures(pictures: &[(u8, &[u8])]) -> Vec<u8> {
    let mut frames = Vec::new();
    for (index, (kind, picture)) in pictures.iter().enumerate() {
        // Each picture needs a description of its own.
        let mut apic = format!("\0image/png\0{}{index}\0", char::from(*kind)).into_bytes();
        apic.extend(*picture);
        frames.extend(b"APIC");
        frames.extend((apic.len() as u32).to_be_bytes());
        frames.extend([0, 0]);
        frames.extend(apic);
    }
    let size = frames.len() as u32;
    let mut tag = b"ID3\x03\0\0".to_vec();
    tag.extend(
        (0..4)
            .rev()
            .map(|shift| ((size >> (7 * shift)) & 0x7f) as u8),
    );
    tag.extend(frames);
    tag.extend(b"TTA1");
    tag
}

#[tokio::test]
async fn renders_and_stores_each_embedded_picture() {
    use sha2::{Digest, Sha256};
    let (front, back, leaflet) = (png(64, 32), png(32, 64), png(16, 16));
    // Back cover is stored first, front cover is duplicated, and a leaflet picture is unrequested.
    let server = Server::start(tagged_with_pictures(&[
        (4, &back),
        (3, &front),
        (3, &front),
        (5, &leaflet),
    ]))
    .await;
    let executor = Executor::new(config()).unwrap();
    let image = |picture: u8| BatchOutput::Image {
        name: format!("image-{picture}"),
        width: 80,
        quality: 80,
        source: ImageSource::EmbeddedArtwork,
        picture,
        optional: true,
        output: server.output(&format!("image-{picture}")),
    };
    let original = |picture: u8| BatchOutput::Picture {
        name: format!("original-{picture}"),
        picture,
        output: server.output(&format!("original-{picture}")),
    };
    let outputs = vec![image(0), original(0), image(1), original(1)];
    let result = executor
        .execute(server.request(
            "pictures",
            Operation::Batch {
                outputs,
                allow_embedded_cue: false,
            },
        ))
        .await
        .unwrap();
    let digest = |bytes: &[u8]| crate::http_io::hex_digest(&Sha256::digest(bytes));
    let described: Vec<_> = result
        .embedded_pictures
        .iter()
        .map(|picture| {
            (
                picture.picture,
                picture.sha256.clone(),
                picture.kind.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        described,
        [
            (0, digest(&front), Some("front_cover")),
            (1, digest(&back), Some("back_cover")),
        ]
    );
    assert_eq!(result.skipped_pictures, 1);
    assert_eq!(server.storage.upload("original-0").1, front);
    assert_eq!(server.storage.upload("original-1").1, back);
    let original = result
        .outputs
        .iter()
        .find(|output| output.name == "original-0")
        .unwrap();
    assert_eq!(original.content_type, "image/png");
    assert!(result.discarded_outputs.is_empty());
}

#[tokio::test]
async fn discards_the_outputs_of_a_missing_picture() {
    let server = Server::start(tagged_with_pictures(&[(3, &png(8, 8))])).await;
    let executor = Executor::new(config()).unwrap();
    let outputs = vec![
        BatchOutput::Image {
            name: "image-3".into(),
            width: 80,
            quality: 80,
            source: ImageSource::EmbeddedArtwork,
            picture: 3,
            optional: true,
            output: server.output("image-3"),
        },
        BatchOutput::Picture {
            name: "original-3".into(),
            picture: 3,
            output: server.output("original-3"),
        },
    ];
    let result = executor
        .execute(server.request(
            "missing",
            Operation::Batch {
                outputs,
                allow_embedded_cue: false,
            },
        ))
        .await
        .unwrap();
    assert!(result.outputs.is_empty());
    assert_eq!(result.discarded_outputs, ["image-3", "original-3"]);
    assert!(result.embedded_pictures.is_empty());
}

#[tokio::test]
async fn reports_digests_of_the_input_and_outputs() {
    let input = png(1000, 500);
    let server = Server::start(input.clone()).await;
    let executor = Executor::new(config()).unwrap();
    let operation = |name: &str| Operation::Batch {
        outputs: vec![BatchOutput::Image {
            name: name.into(),
            width: 480,
            quality: 80,
            source: ImageSource::Input,
            picture: 0,
            optional: false,
            output: server.output(name),
        }],
        allow_embedded_cue: false,
    };
    let result = executor
        .execute(server.request("digests", operation("w480")))
        .await
        .unwrap();
    assert_eq!(result.input.bytes, input.len() as u64);
    assert_eq!(result.input.crc32, crc32fast::hash(&input));
    assert_eq!(result.input.sha256.len(), 64);
    let (_, stored) = server.storage.upload("w480");
    assert_eq!(result.outputs[0].crc32, crc32fast::hash(&stored));
}

#[tokio::test]
async fn image_operation_rejects_non_images() {
    let server = Server::start(b"not an image at all".to_vec()).await;
    let executor = Executor::new(config()).unwrap();
    let error = executor
        .execute(server.request(
            "not-image",
            Operation::Batch {
                outputs: vec![BatchOutput::Image {
                    name: "w80".into(),
                    width: 80,
                    quality: 80,
                    source: ImageSource::Input,
                    picture: 0,
                    optional: false,
                    output: server.output("w80"),
                }],
                allow_embedded_cue: false,
            },
        ))
        .await
        .unwrap_err();
    assert!(matches!(error, AppError::Media(_)), "{error}");
}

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
fn fingerprint_ignores_rotating_signatures_but_not_object_keys() {
    let first = request(Operation::Batch {
        outputs: vec![BatchOutput::Audio {
            name: "audio".into(),
            codec: AudioCodec::Opus,
            bitrate_kbps: 96,
            start_frame: None,
            end_frame: None,
            time_base: 75,
            prepend_silence_frames: 0,
            append_silence_frames: 0,
            output: output("first.weba"),
        }],
        allow_embedded_cue: false,
    });
    let mut resigned = first.clone();
    resigned.input.url.set_query(Some("signature=replaced"));
    {
        let Operation::Batch { outputs, .. } = &mut resigned.operation else {
            unreachable!()
        };
        let BatchOutput::Audio { output, .. } = &mut outputs[0] else {
            unreachable!()
        };
        output.url.set_query(Some("signature=replaced"));
    }
    assert_eq!(
        fingerprint(&first).unwrap(),
        fingerprint(&resigned).unwrap()
    );

    let Operation::Batch { outputs, .. } = &mut resigned.operation else {
        unreachable!()
    };
    let BatchOutput::Audio { output, .. } = &mut outputs[0] else {
        unreachable!()
    };
    output.url.set_path("/second.weba");
    assert_ne!(
        fingerprint(&first).unwrap(),
        fingerprint(&resigned).unwrap()
    );
}

#[tokio::test]
async fn rejects_work_instead_of_building_an_unbounded_queue() {
    let config = Config {
        release_id: "test".to_owned(),
        bind_addr: "127.0.0.1:8080".parse().unwrap(),
        concurrency: 1,
        max_input_bytes: 1024,
        max_output_bytes: 1024,
        max_duration: std::time::Duration::from_secs(1),
        max_idempotency_entries: 10,
        allow_http_localhost: false,
        audio_workers: None,
        max_audio_duration: None,
    };
    let executor = Executor::new(config).unwrap();
    let _occupied = executor.permits.clone().acquire_owned().await.unwrap();
    let job = request(Operation::Batch {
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
    assert!(matches!(executor.execute(job).await, Err(AppError::Busy)));
    assert!(executor.jobs.lock().is_empty());
}

#[tokio::test]
async fn runs_a_job_again_after_its_caller_disconnected() {
    let server = Server::start(png(120, 80)).await;
    // Accepts connections and never answers, so the first run stays at its download.
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let executor = Executor::new(config()).unwrap();
    let inspect = |address| -> JobRequest {
        serde_json::from_value(serde_json::json!({
            "job_id": "dropped",
            "input": { "url": format!("http://{address}/input") },
            "operation": { "type": "inspect", "kind": "image" },
        }))
        .unwrap()
    };

    let stalled = inspect(silent.local_addr().unwrap());
    {
        let mut first = std::pin::pin!(executor.execute(stalled.clone()));
        let waited = timeout(std::time::Duration::from_millis(100), &mut first).await;
        assert!(waited.is_err());
        assert!(matches!(
            executor.execute(stalled).await,
            Err(AppError::AlreadyRunning)
        ));
    }

    let result = executor.execute(inspect(server.address)).await.unwrap();
    assert_eq!(result.outputs.len(), 1);
}

#[tokio::test]
async fn inspect_image_measures_metadata_and_placeholder_without_uploading() {
    let server = Server::start(png(120, 80)).await;
    let executor = Executor::new(config()).unwrap();
    let body = serde_json::json!({
        "job_id": "inspect-img-1",
        "input": { "url": format!("http://{}/input", server.address) },
        "operation": { "type": "inspect", "kind": "image" },
    });
    let job: JobRequest = serde_json::from_value(body).unwrap();

    let result = executor.execute(job).await.unwrap();
    assert_eq!(server.storage.count(), 0);
    let info = result.input.image_info.expect("source image info");
    assert_eq!((info.width, info.height), (120, 80));
    assert_eq!(result.outputs.len(), 1);
    assert_eq!(result.outputs[0].name, "image");
    assert!(result.outputs[0].palette.is_some());
    assert!(
        result.outputs[0]
            .placeholder
            .as_deref()
            .is_some_and(|value| value.starts_with("v1:"))
    );
}

#[tokio::test]
async fn inspect_audio_measures_metadata_and_spectrum_without_uploading() {
    let server = Server::start(sine_wav(1.5, 48_000)).await;
    let executor = Executor::new(config()).unwrap();
    let body = serde_json::json!({
        "job_id": "inspect-audio-1",
        "input": { "url": format!("http://{}/input", server.address) },
        "operation": {
            "type": "inspect",
            "kind": "audio",
            "ranges": [{ "name": "track-1" }],
        },
    });
    let job: JobRequest = serde_json::from_value(body).unwrap();

    let result = executor.execute(job).await.unwrap();
    assert_eq!(server.storage.count(), 0);
    let info = result.input.audio_info.expect("source audio info");
    assert_eq!(info.sample_rate, 48_000);
    assert_eq!(result.outputs.len(), 1);
    assert_eq!(result.outputs[0].name, "track-1");
    let analysis = result.outputs[0].analysis.as_ref().expect("audio analysis");
    assert_eq!(analysis.algorithm, "streamist-audio-analysis/2");
    assert!(analysis.spectrum.is_some());
}
