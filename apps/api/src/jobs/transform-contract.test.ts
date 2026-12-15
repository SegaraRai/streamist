import { TransformCommandSchema } from "@streamist/core";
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
    expect(request.operation.type).toBe("batch");
    expect(request.operation.outputs).toHaveLength(2);
    expect(request.operation.outputs[0]).toMatchObject({
      type: "audio",
      output: { content_type: "audio/webm; codecs=opus" },
      start_frame: 75,
      end_frame: 150,
      time_base: 75,
      prepend_silence_frames: 10,
      append_silence_frames: 20,
      name: command.artifacts[0]!.artifactId,
    });
    expect(request.operation.outputs[1]).toMatchObject({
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

  it("keeps repeated names, line breaks and the tempo", () => {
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
});
