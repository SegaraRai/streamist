import { TransformCommandSchema } from "@streamist/core/ingest";
import { describe, expect, it } from "vite-plus/test";

import {
  mapContainerResult,
  mapContainerSourceMetadata,
  toContainerBatchRequest,
  verifyContainerObjects,
  type ContainerResult,
} from "./transform-contract.ts";

const digest = "a".repeat(64);
const command = TransformCommandSchema.parse({
  schemaVersion: 1,
  idempotencyKey: "idempotency-key-0001",
  userId: "0191d7b8-0000-7000-8000-000000000001",
  jobId: "0191d7b8-0000-7000-8000-000000000002",
  itemId: "0191d7b8-0000-7000-8000-000000000003",
  sourceFileId: "0191d7b8-0000-7000-8000-000000000004",
  sourceObjectKey: "users/user/source.flac",
  expectedSourceSha256: digest,
  artifacts: [
    {
      artifactId: "0191d7b8-0000-7000-8000-000000000005",
      variantId: "0191d7b8-0000-7000-8000-000000000006",
      destinationObjectKey: "users/user/track.weba",
      spec: {
        kind: "audio",
        format: "opus",
        bitrateKbps: 96,
        qualityTier: "mobile",
        cueRange: {
          trackNumber: 1,
          startFrame: 75,
          endFrame: 150,
          prependSilenceFrames: 10,
          appendSilenceFrames: 20,
        },
      },
    },
    {
      artifactId: "0191d7b8-0000-7000-8000-000000000007",
      variantId: "0191d7b8-0000-7000-8000-000000000008",
      destinationObjectKey: "users/user/cover.avif",
      optional: true,
      spec: {
        kind: "image",
        format: "avif",
        source: "embedded_artwork",
        fit: "inside",
        width: 480,
        height: 480,
        quality: 85,
      },
    },
  ],
});

describe("container batch contract", () => {
  it("puts every source artifact in one mixed batch request", () => {
    const request = toContainerBatchRequest(
      command,
      "https://storage.example/input?signature=one",
      new Map([
        [command.artifacts[0]!.artifactId, "https://storage.example/audio?signature=one"],
        [command.artifacts[1]!.artifactId, "https://storage.example/image?signature=one"],
      ]),
    );

    expect(request.input).toEqual({
      url: "https://storage.example/input?signature=one",
      expected_sha256: digest,
    });
    const { operation } = request;
    if (operation.type !== "batch") {
      throw new Error("Expected a batch operation");
    }
    expect(operation.outputs).toHaveLength(2);
    expect(operation.outputs[0]).toMatchObject({
      type: "audio",
      output: { content_type: "audio/webm; codecs=opus" },
      start_frame: 75,
      end_frame: 150,
      time_base: 75,
      prepend_silence_frames: 10,
      append_silence_frames: 20,
      name: command.artifacts[0]!.artifactId,
    });
    expect(operation.outputs[1]).toMatchObject({
      type: "image",
      width: 480,
      source: "embedded_artwork",
      optional: true,
      name: command.artifacts[1]!.artifactId,
    });
  });

  it("discards an optional embedded artwork output without failing its audio batch", () => {
    const result: ContainerResult = {
      job_id: `${command.jobId}:${command.itemId}`,
      status: "completed",
      input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
      outputs: [
        {
          name: command.artifacts[0]!.artifactId,
          bytes: 10,
          content_type: "audio/webm; codecs=opus",
          sha256: digest,
          crc32: 0,
        },
      ],
      discarded_outputs: [command.artifacts[1]!.artifactId],
    };

    expect(mapContainerResult(command, result)).toEqual([
      expect.objectContaining({
        outcome: "ready",
        byteSize: 10,
      }),
      expect.objectContaining({
        outcome: "discarded",
        artifactId: command.artifacts[1]!.artifactId,
      }),
    ]);
    expect(() =>
      verifyContainerObjects(
        command,
        result,
        new Map([
          [command.artifacts[0]!.artifactId, 10],
          [command.artifacts[1]!.artifactId, null],
        ]),
      ),
    ).not.toThrow();
  });

  it("rejects a partial or truncated R2 write before finalization", () => {
    const result: ContainerResult = {
      job_id: `${command.jobId}:${command.itemId}`,
      status: "completed",
      input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
      outputs: command.artifacts.map((artifact, index) => ({
        name: artifact.artifactId,
        bytes: index + 10,
        content_type: index === 0 ? "audio/webm; codecs=opus" : "image/avif",
        sha256: digest,
        crc32: 0,
      })),
    };
    const complete = new Map(
      command.artifacts.map((artifact, index) => [artifact.artifactId, index + 10]),
    );
    expect(() => verifyContainerObjects(command, result, complete)).not.toThrow();
    expect(() =>
      verifyContainerObjects(
        command,
        result,
        new Map([
          [command.artifacts[0]!.artifactId, 10],
          [command.artifacts[1]!.artifactId, null],
        ]),
      ),
    ).toThrow(/verification failed/u);
    expect(() =>
      verifyContainerObjects(
        command,
        result,
        new Map([
          [command.artifacts[0]!.artifactId, 9],
          [command.artifacts[1]!.artifactId, 11],
        ]),
      ),
    ).toThrow(/verification failed/u);
  });

  it("matches outputs by artifact name instead of response order", () => {
    const result: ContainerResult = {
      job_id: `${command.jobId}:${command.itemId}`,
      status: "completed",
      input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
      outputs: [
        {
          name: command.artifacts[1]!.artifactId,
          bytes: 20,
          content_type: "image/avif",
          sha256: "b".repeat(64),
          crc32: 0xffff_ffff,
          palette: {
            algorithm: "oklab-kmeans-v1",
            dominant: "#112233",
            accent: "#84ccaf",
            swatches: [
              {
                hex: "#84ccaf",
                population: 1,
                x: 0.5,
                y: 0.5,
                lightness: 0.8,
                chroma: 0.12,
                hue: 165,
              },
            ],
          },
        },
        {
          name: command.artifacts[0]!.artifactId,
          bytes: 10,
          content_type: "audio/webm; codecs=opus",
          sha256: digest,
          crc32: 7,
          duration_ms: 1_000,
        },
      ],
    };

    expect(mapContainerResult(command, result)).toEqual([
      expect.objectContaining({ byteSize: 10, sha256: digest, crc32: 7, durationMs: 1_000 }),
      expect.objectContaining({ byteSize: 20, sha256: "b".repeat(64), crc32: 0xffff_ffff }),
    ]);
  });

  it("validates and maps an extracted image palette", () => {
    const result: ContainerResult = {
      job_id: `${command.jobId}:${command.itemId}`,
      status: "completed",
      input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
      outputs: [
        {
          name: command.artifacts[0]!.artifactId,
          bytes: 10,
          content_type: "audio/webm; codecs=opus",
          sha256: digest,
          crc32: 0,
        },
        {
          name: command.artifacts[1]!.artifactId,
          bytes: 20,
          content_type: "image/avif",
          sha256: digest,
          crc32: 0,
          width: 480,
          height: 480,
          palette: {
            algorithm: "oklab-kmeans-v1",
            dominant: "#112233",
            accent: "#84ccaf",
            swatches: [
              {
                hex: "#84ccaf",
                population: 1,
                x: 0.5,
                y: 0.5,
                lightness: 0.8,
                chroma: 0.12,
                hue: 165,
              },
            ],
          },
        },
      ],
    };

    expect(mapContainerResult(command, result)[1]).toMatchObject({
      outcome: "ready",
      palette: {
        algorithm: "oklab-kmeans-v1",
        accent: "#84ccaf",
      },
    });
    const palette = result.outputs[1]!.palette!;
    delete result.outputs[1]!.palette;
    expect(() => mapContainerResult(command, result)).toThrow(/palette/u);
    result.outputs[1]!.palette = palette;
    result.outputs[1]!.palette.swatches[0]!.population = 2;
    expect(() => mapContainerResult(command, result)).toThrow(/palette/u);
  });

  it("validates and maps an audio analysis", () => {
    const analysis = {
      algorithm: "streamist-audio-analysis/1",
      loudness: {
        integrated_lufs: -9.4,
        true_peak_dbtp: 0.3,
        loudness_range_lu: 5.1,
        max_momentary_lufs: -6.2,
        max_short_term_lufs: -7.8,
        histogram: [
          [600, 12],
          [606, 40],
        ] as Array<[number, number]>,
      },
      silence: {
        audible_start_ms: 20,
        audible_end_ms: 995,
        gaps: [],
      },
      waveform: {
        points: 2,
        peak: "gP8=",
        rms: "QIA=",
      },
      signal: {
        mono: false,
        sample_rate: 44_100,
        channels: 2,
        pcm_sha256: "c".repeat(64),
        sample_peak_dbfs: -0.1,
        clipped_samples: 0,
        clip_events: 0,
      },
    };
    const result: ContainerResult = {
      job_id: `${command.jobId}:${command.itemId}`,
      status: "completed",
      input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
      outputs: [
        {
          name: command.artifacts[0]!.artifactId,
          bytes: 10,
          content_type: "audio/webm; codecs=opus",
          sha256: digest,
          crc32: 0,
          duration_ms: 1_000,
          analysis,
        },
      ],
      discarded_outputs: [command.artifacts[1]!.artifactId],
    };

    expect(mapContainerResult(command, result)[0]).toMatchObject({
      outcome: "ready",
      analysis: {
        loudness: {
          integratedLufs: -9.4,
          histogram: [
            [600, 12],
            [606, 40],
          ],
        },
        silence: { audibleStartMs: 20, audibleEndMs: 995 },
        signal: { sampleRate: 44_100, pcmSha256: "c".repeat(64) },
      },
    });
    analysis.loudness.histogram = [
      [606, 40],
      [600, 12],
    ];
    expect(() => mapContainerResult(command, result)).toThrow(/audio analysis/u);
  });

  it("rejects missing and duplicate output identities", () => {
    const output = {
      name: command.artifacts[0]!.artifactId,
      bytes: 10,
      content_type: "audio/webm; codecs=opus",
      sha256: digest,
      crc32: 0,
    };
    expect(() =>
      mapContainerResult(command, {
        job_id: `${command.jobId}:${command.itemId}`,
        status: "completed",
        input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
        outputs: [output],
      }),
    ).toThrow(/count/u);
    expect(() =>
      mapContainerResult(command, {
        job_id: `${command.jobId}:${command.itemId}`,
        status: "completed",
        input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
        outputs: [output, output],
      }),
    ).toThrow(/Duplicate/u);
  });

  it("rejects an output media type that loses the codec or changes container", () => {
    const result: ContainerResult = {
      job_id: `${command.jobId}:${command.itemId}`,
      status: "completed",
      input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
      outputs: [
        {
          name: command.artifacts[0]!.artifactId,
          bytes: 10,
          content_type: "audio/ogg",
          sha256: digest,
          crc32: 0,
        },
        {
          name: command.artifacts[1]!.artifactId,
          bytes: 20,
          content_type: "image/avif",
          sha256: digest,
          crc32: 0,
        },
      ],
    };

    expect(() => mapContainerResult(command, result)).toThrow(/media type/u);
  });

  it("omits out-of-range track and disc numbers", () => {
    const numbers = (track_number: number, disc_number: number) =>
      mapContainerSourceMetadata({
        job_id: "metadata",
        status: "completed",
        input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
        outputs: [],
        source_metadata: { title: "Track", track_number, disc_number },
      });
    expect(numbers(999, 999)).toEqual({ title: "Track", trackNumber: 999, discNumber: 999 });
    expect(numbers(0, 0)).toEqual({ title: "Track", trackNumber: 0 });
    expect(numbers(1_000, 2_024)).toEqual({ title: "Track" });
  });

  it("normalizes whitespace and control characters in text tags without altering width or punctuation", () => {
    expect(
      mapContainerSourceMetadata({
        job_id: "metadata",
        status: "completed",
        input: {
          bytes: 4,
          sha256: digest,
          crc32: 0x1234_abcd,
        },
        outputs: [],
        source_metadata: {
          title: "見参！　テ\u3099モ  \r\n(inst)\u0000",
          artist: "\u200b",
          comment: "a\r\n  b\u0007\n",
        },
      }),
    ).toEqual({
      title: "見参！　デモ (inst)",
      comment: "a\n  b",
    });
  });

  it("omits out-of-range BPM values", () => {
    const tempo = (bpm: number) =>
      mapContainerSourceMetadata({
        job_id: "metadata",
        status: "completed",
        input: {
          bytes: 4,
          sha256: digest,
          crc32: 0x1234_abcd,
        },
        outputs: [],
        source_metadata: {
          title: "Track",
          bpm,
        },
      });
    expect(tempo(174.5)).toEqual({ title: "Track", bpm: 174.5 });
    expect(tempo(12_800)).toEqual({ title: "Track" });
  });

  it("normalizes bounded audio tags without trusting invalid dates", () => {
    expect(
      mapContainerSourceMetadata({
        job_id: "metadata",
        status: "completed",
        input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
        outputs: [],
        source_metadata: {
          title: "  Track\nTitle  ",
          album: "Album",
          artist: "Artist",
          album_artist: "Album Artist",
          track_number: 3,
          disc_number: 2,
          date: "2024/07",
        },
      }),
    ).toEqual({
      title: "Track Title",
      album: "Album",
      artist: "Artist",
      albumArtist: "Album Artist",
      trackNumber: 3,
      discNumber: 2,
      releaseDate: {
        value: "2024-07-01",
        precision: "month",
      },
    });
    expect(
      mapContainerSourceMetadata({
        job_id: "invalid-date",
        status: "completed",
        input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
        outputs: [],
        source_metadata: {
          date: "2024-99-99",
        },
      }),
    ).toEqual({});
  });

  it("deduplicates credit names, preserves line breaks in comments/lyrics, and retains valid BPM", () => {
    expect(
      mapContainerSourceMetadata({
        job_id: "metadata",
        status: "completed",
        input: { bytes: 4, sha256: digest, crc32: 0x1234_abcd },
        outputs: [],
        source_metadata: {
          artist: "First",
          artists: ["First", " Second ", "First"],
          composer: "Writer",
          composers: ["Writer", "Writer "],
          comment: "One\r\nTwo",
          lyrics: "\nLine one\n\nLine two\n",
          bpm: 128.5,
        },
      }),
    ).toEqual({
      artist: "First",
      artists: ["First", "Second"],
      composer: "Writer",
      comment: "One\nTwo",
      lyrics: "Line one\n\nLine two",
      bpm: 128.5,
    });
  });

  it("maps inspect requests and results for image placeholders and audio spectrum analysis", () => {
    const imageCmd = TransformCommandSchema.parse({
      schemaVersion: 1,
      idempotencyKey: "metadata-backfill:user-1:img-1:job-1",
      userId: "0195f1b2-7b4d-71a1-a8d0-000000000000",
      jobId: "0195f1b2-7b4d-71a1-a8d0-000000000001",
      itemId: "0195f1b2-7b4d-71a1-a8d0-000000000002",
      sourceFileId: "0195f1b2-7b4d-71a1-a8d0-000000000003",
      sourceObjectKey: "sources/user-1/cover.jpg",
      executor: "cloud",
      artifacts: [],
      inspectPlan: {
        kind: "image",
        imageId: "0195f1b2-7b4d-71a1-a8d0-000000000004",
      },
    });
    expect(toContainerBatchRequest(imageCmd, "https://r2/in", new Map()).operation).toEqual({
      type: "inspect",
      kind: "image",
    });
    const placeholder = `v1:${"A".repeat(54)}`;
    expect(
      mapContainerResult(imageCmd, {
        job_id: `${imageCmd.jobId}:${imageCmd.itemId}`,
        status: "completed",
        input: { bytes: 100, sha256: digest, crc32: 1 },
        outputs: [
          {
            name: "image",
            bytes: 0,
            content_type: "application/octet-stream",
            sha256: digest,
            crc32: 0,
            width: 1000,
            height: 1000,
            placeholder,
          },
        ],
      }),
    ).toEqual([
      {
        outcome: "ready",
        artifactId: "0195f1b2-7b4d-71a1-a8d0-000000000004",
        objectKey: "",
        byteSize: 0,
        sha256: digest,
        crc32: 0,
        width: 1000,
        height: 1000,
        placeholder,
      },
    ]);

    const trackId = "0195f1b2-7b4d-71a1-a8d0-000000000005";
    const audioCmd = TransformCommandSchema.parse({
      ...imageCmd,
      inspectPlan: {
        kind: "audio",
        tracks: [{ trackId, cueRange: null }],
      },
    });
    expect(toContainerBatchRequest(audioCmd, "https://r2/in", new Map()).operation).toEqual({
      type: "inspect",
      kind: "audio",
      ranges: [{ name: trackId }],
    });
    expect(
      mapContainerResult(audioCmd, {
        job_id: `${audioCmd.jobId}:${audioCmd.itemId}`,
        status: "completed",
        input: { bytes: 100, sha256: digest, crc32: 1 },
        outputs: [
          {
            name: trackId,
            bytes: 0,
            content_type: "application/octet-stream",
            sha256: digest,
            crc32: 0,
            analysis: {
              algorithm: "streamist-audio-analysis/2",
              loudness: {
                integrated_lufs: -12,
                true_peak_dbtp: -0.5,
                loudness_range_lu: 4.5,
                max_momentary_lufs: -9,
                max_short_term_lufs: -10,
                histogram: [[580, 10]],
              },
              silence: { audible_start_ms: 0, audible_end_ms: 1000, gaps: [] },
              waveform: { points: 2, peak: "gP8=", rms: "QIA=" },
              signal: {
                mono: false,
                sample_rate: 44_100,
                channels: 2,
                pcm_sha256: digest,
                sample_peak_dbfs: -0.5,
                clipped_samples: 0,
                clip_events: 0,
              },
              spectrum: {
                bins: 96,
                nyquist_hz: 22_050,
                mean: "AAAA",
                p95: "////",
                effective_cutoff_hz: 16_000,
                rolloff_99_hz: 14_200,
                shelf_drop_db: 38.5,
              },
            },
          },
        ],
      })[0],
    ).toMatchObject({
      outcome: "ready",
      artifactId: trackId,
      analysis: {
        algorithm: "streamist-audio-analysis/2",
        spectrum: {
          bins: 96,
          nyquistHz: 22_050,
          effectiveCutoffHz: 16_000,
          rolloff99Hz: 14_200,
          shelfDropDb: 38.5,
        },
      },
    });
  });
});
