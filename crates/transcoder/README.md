# Streamist transcoder

Converts uploaded music and artwork: it decodes the original, makes Opus audio and AVIF images, and
reads the tags, the embedded pictures, the loudness and the color palettes. The same program runs in
two places:

- **On the server**, as an HTTP service in Cloudflare Containers that the API calls for each import.
- **On your computer**, as `streamist-transcoder local`, which the CLI and the Windows app run. You
  need to call it yourself only when you write
  [an import tool of your own](../../docs/IMPORT.md#measuring-audio-and-images).

It starts no other programs. Every codec is either pure Rust or a C library linked statically from
`crates/media-sys/vendor`.

## What it reads and makes

|        | Reads                                                                                                    | Makes                                                                 |
| ------ | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Audio  | FLAC, WAV, AIFF, CAF, ALAC, AAC, MP3, Vorbis, Opus, Matroska and WebM, Monkey's Audio, TAK, TTA, WavPack | Opus in WebM, stereo at 48 kHz, 1–512 kbps                            |
| Images | JPEG, PNG, WebP, TIFF, BMP, GIF, ICO, TGA, QOI, PNM, HEIC, HEIF, AVIF, JPEG XL                           | AVIF, 8-bit sRGB, up to 16,384 px wide, quality 1–100 (80 by default) |

Formats are recognized from the content, not from the file name. Images are rotated upright, never
enlarged, and carry no metadata. Audio is encoded with unconstrained VBR in 20 ms frames at
complexity 10. The same input always gives the same bytes. The presets for new imports
are `DEFAULT_AUDIO_PRESETS` and `DEFAULT_IMAGE_PRESET` in
[packages/core/src/ingest/media.ts](../../packages/core/src/ingest/media.ts).

## Local mode

```sh
streamist-transcoder local disc.flac < request.json > result.json
```

This runs one job and exits. It reads the request from standard input, takes the named file instead
of downloading `input.url`, uploads each output to the signed URL the request gives, and writes
the result to standard output. `expected_sha256` and `MAX_INPUT_BYTES` are checked as for a
download. The timeout is 6 hours unless `JOB_TIMEOUT_SECONDS` is set.

```sh
streamist-transcoder hash disc.flac 0-13500 13500-
```

This prints the hashes that an import records as `pcm_sha256`, without converting anything: of the
whole file, or of each `START-[END]` range in CUE frames (1/75 s). The JSON has them in
`pcm_sha256`, with `audio_info` and, if the file has one, the `embedded_cue` in Base64. The CLI's
`streamist hash` works out the ranges from the CUE sheet.

The binary comes with the [CLI](../../packages/cli/README.md). To build it, without the HTTP service:

```sh
cargo build --release -p streamist-transcoder --no-default-features
```

## Jobs

```json
{
  "job_id": "job_01HX",
  "input": {
    "url": "https://signed-r2.example/input",
    "expected_size_bytes": 1048576,
    "expected_sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  },
  "operation": {
    "type": "batch",
    "outputs": [
      {
        "type": "audio",
        "name": "track-1-opus-96",
        "codec": "opus",
        "bitrate_kbps": 96,
        "start_frame": 0,
        "end_frame": 13500000,
        "time_base": 75,
        "output": {
          "url": "https://signed-r2.example/track-1.weba"
        }
      },
      {
        "type": "image",
        "name": "cover-480",
        "width": 480,
        "quality": 80,
        "source": "embedded_artwork",
        "optional": true,
        "output": {
          "url": "https://signed-r2.example/cover-480.avif"
        }
      }
    ]
  },
  "callback_url": "https://api.example/jobs/job_01HX/callback"
}
```

A `batch` reads its input once and makes 1 to 512 outputs:

- **`audio`** encodes the whole file, or the range from `start_frame` to `end_frame`, counted in
  units of 1/`time_base` second (75, the frames of a CUE sheet, by default). Outputs of one range
  share a single decode, and ranges are encoded in parallel.
- **`image`** makes one width, of the input itself (`"source": "input"`, the default) or of a picture
  embedded in its tags (`"embedded_artwork"`). `picture` chooses which one, from 0: the front cover
  comes first, and repeated pictures count once.
- **`picture`** saves an embedded picture byte for byte as the tags hold it.

The `audio`, `image` (up to 16 widths) and `cue_split` (ranges in milliseconds) operations make
only outputs of their kind. [src/contract.rs](src/contract.rs) defines every field.

If `expected_sha256` is given and the input differs, nothing is converted or uploaded.

### Results

```json
{
  "job_id": "job_01HX",
  "status": "completed",
  "input": {
    "bytes": 1048576,
    "sha256": "0123…",
    "crc32": 907060870
  },
  "outputs": [
    {
      "name": "track-1-opus-96",
      "bytes": 98304,
      "content_type": "audio/webm; codecs=opus",
      "sha256": "abcd…",
      "crc32": 3421780262,
      "duration_ms": 180000,
      "analysis": {}
    }
  ]
}
```

| Field               | Contents                                                                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `input`             | The size and checksums of the file as it was read                                                                                      |
| `outputs`           | Each output's size and checksums; `duration_ms` for audio; `width`, `height` and `palette` for images; `analysis` once per audio range |
| `discarded_outputs` | Names of outputs whose embedded picture does not exist or cannot be decoded                                                            |
| `source_metadata`   | The tags of an audio file, normalized, and in `raw_tags` every text tag as written (64 KiB each, 256 KiB in all)                       |
| `embedded_pictures` | The embedded pictures that were used: number, SHA-256, media type and kind                                                             |
| `skipped_pictures`  | How many pictures the file holds beyond the last one asked for                                                                         |

## HTTP service

| Request         | Answer                                   |
| --------------- | ---------------------------------------- |
| `GET /healthz`  | The process is alive                     |
| `GET /readyz`   | The process can take jobs                |
| `POST /v1/jobs` | Runs the job and answers with its result |

`job_id` makes a job idempotent within one process: repeating a finished request answers the stored
result, repeating a running one answers 429, and reusing the ID for a different request answers 409.
A job whose caller disconnects is stopped and forgotten, so it can be sent again. The query and
fragment of signed URLs do not count as a difference, so a retry may carry newly signed ones.
Idempotency beyond the process is up to the caller. The result is also sent to `callback_url`, if
there is one.

URLs must use HTTPS, without user information, and redirects are not followed. Signed URLs are never
logged. At startup the service checks that its encoders work, and exits if they do not.

### Configuration

| Variable                  |        Default | Meaning                                                    |
| ------------------------- | -------------: | ---------------------------------------------------------- |
| `BIND_ADDR`               | `0.0.0.0:8080` | Address to listen on                                       |
| `MAX_CONCURRENCY`         |            `1` | Jobs at a time                                             |
| `MAX_INPUT_BYTES`         |   `2147483648` | Largest input                                              |
| `MAX_OUTPUT_BYTES`        |   `2147483648` | Largest single output                                      |
| `JOB_TIMEOUT_SECONDS`     |          `900` | Time for the download, conversion and uploads of a job     |
| `MAX_AUDIO_SECONDS`       |              - | Longest audio accepted (any length if unset)               |
| `AUDIO_WORKERS`           |              - | Audio ranges encoded in parallel (half the cores if unset) |
| `MAX_IDEMPOTENCY_ENTRIES` |        `10000` | Finished results kept in memory                            |
| `ALLOW_HTTP_LOCALHOST`    |        `false` | Accept `http://localhost` URLs, for integration tests only |
| `RELEASE_ID`              |        `local` | Release that the service reports                           |
| `RUST_LOG`                |              - | Log filter                                                 |

## Development

Building needs CMake, a C and C++ compiler, and the codec sources
(`git submodule update --init --depth 1`). With NASM on `PATH`, AVIF encoding is several times faster.

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
docker build --platform linux/amd64 -t streamist-transcoder -f crates/transcoder/Dockerfile .
vp run test:transcoder-smoke streamist-transcoder
```

| Path                              | Contents                                                                 |
| --------------------------------- | ------------------------------------------------------------------------ |
| `src/executor/`                   | Validating and running jobs, and local mode                              |
| `src/server.rs`, `src/http_io.rs` | The HTTP service, downloads and uploads                                  |
| `examples/`                       | `encode_audio`, `render_image` and `read_tags`, for trying one step      |
| `scripts/smoke.ts`                | End-to-end test of the container image, also run in CI                   |
| `crates/media`                    | The audio, image and tag pipeline                                        |
| `crates/media-sys`                | The C libraries and their bindings ([VENDOR.md](../media-sys/VENDOR.md)) |
| `crates/tak`, `crates/tta`        | TAK and TTA decoders                                                     |
