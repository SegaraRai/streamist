import { TransformCommandSchema } from "@streamist/core/ingest";
import { describe, expect, it } from "vite-plus/test";

import {
  EMBEDDED_CUE_INVALID,
  EMBEDDED_CUE_OUT_OF_RANGE,
  replanCommandForEmbeddedCue,
  resolveEmbeddedCueBytes,
} from "./embedded-cue.ts";

const UTF8_CUE = `PERFORMER "Album Artist"
TITLE "Album Title"
CATALOG 4988001234567
REM GENRE Rock
REM DATE 2024
FILE "CDImage.wav" WAVE
  TRACK 01 AUDIO
    TITLE "Opening"
    PERFORMER "Track Artist"
    ISRC JPTST2400001
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Second"
    INDEX 01 00:02:00
`;

describe("resolveEmbeddedCueBytes", () => {
  it("parses valid UTF-8 embedded CUE and binds single FILE regardless of filename", () => {
    const bytes = new TextEncoder().encode(UTF8_CUE);
    const result = resolveEmbeddedCueBytes(bytes, 10_000);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") {
      return;
    }
    expect(result.sheet.title).toBe("Album Title");
    expect(result.cueFile.tracks).toHaveLength(2);
  });

  it("rejects embedded CUE when a track starts past the audio duration", () => {
    const bytes = new TextEncoder().encode(UTF8_CUE);
    // Track 02 starts at 2000 ms, so a 1500 ms audio file cannot contain it.
    const result = resolveEmbeddedCueBytes(bytes, 1_500);
    expect(result).toMatchObject({
      status: "invalid",
      code: EMBEDDED_CUE_OUT_OF_RANGE,
    });
  });

  it("rejects multi-FILE embedded CUE sheets", () => {
    const multiFile = `FILE "a.wav" WAVE
  TRACK 01 AUDIO
    INDEX 01 00:00:00
FILE "b.wav" WAVE
  TRACK 02 AUDIO
    INDEX 01 00:00:00
`;
    const result = resolveEmbeddedCueBytes(new TextEncoder().encode(multiFile), 10_000);
    expect(result).toMatchObject({
      status: "invalid",
      code: EMBEDDED_CUE_INVALID,
    });
  });

  it("detects ambiguous legacy encoding and resolves when explicit encoding is given", () => {
    // Shift_JIS "日本" (93 fa 96 7b) in a short title is ambiguous between legacy CJK encodings.
    const prefix = new TextEncoder().encode('TITLE "');
    const sjis = Uint8Array.from([0x93, 0xfa, 0x96, 0x7b]);
    const suffix = new TextEncoder().encode(
      '"\nFILE "disc.wav" WAVE\n  TRACK 01 AUDIO\n    TITLE "Track"\n    INDEX 01 00:00:00\n',
    );
    const bytes = new Uint8Array(prefix.length + sjis.length + suffix.length);
    bytes.set(prefix, 0);
    bytes.set(sjis, prefix.length);
    bytes.set(suffix, prefix.length + sjis.length);

    const ambiguous = resolveEmbeddedCueBytes(bytes, 10_000);
    expect(ambiguous.status).toBe("ambiguous");

    const explicit = resolveEmbeddedCueBytes(bytes, 10_000, "shift_jis");
    expect(explicit.status).toBe("ok");
    if (explicit.status === "ok") {
      expect(explicit.sheet.title).toBe("日本");
    }
  });
});

describe("replanCommandForEmbeddedCue", () => {
  it("rebuilds artifacts, ingestPlan, and disables allowEmbeddedCue", () => {
    const base = TransformCommandSchema.parse({
      schemaVersion: 1,
      idempotencyKey: "transform:0198f4ec-7bb9-7000-8000-000000000001:file1",
      userId: "0198f4ec-7bb9-7000-8000-000000000001",
      jobId: "0198f4ec-7bb9-7000-8000-000000000002",
      itemId: "0198f4ec-7bb9-7000-8000-000000000003",
      sourceFileId: "0198f4ec-7bb9-7000-8000-000000000004",
      sourceObjectKey: "users/0198f4ec-7bb9-7000-8000-000000000001/sources/s/f",
      executor: "cloud",
      allowEmbeddedCue: true,
      artifacts: [
        {
          artifactId: "0198f4ec-7bb9-7000-8000-000000000005",
          variantId: "0198f4ec-7bb9-7000-8000-000000000006",
          destinationObjectKey: "users/0198f4ec-7bb9-7000-8000-000000000001/tracks/t/opus-96.weba",
          optional: false,
          spec: {
            kind: "audio",
            format: "opus",
            bitrateKbps: 96,
            qualityTier: "mobile",
            cueRange: null,
          },
        },
      ],
      ingestPlan: {
        useSourceMetadata: true,
        album: {
          id: "0198f4ec-7bb9-7000-8000-000000000007",
          title: "disc",
          artistNames: ["Unknown Artist"],
        },
        discCatalog: null,
        tracks: [
          {
            id: "0198f4ec-7bb9-7000-8000-000000000008",
            title: "disc",
            artistNames: ["Unknown Artist"],
            trackNumber: 0,
            discNumber: 1,
            durationMs: 0,
            artifactIds: ["0198f4ec-7bb9-7000-8000-000000000005"],
          },
        ],
      },
      embeddedPictures: {
        limit: 48,
        format: "avif",
        quality: 80,
        widths: [80, 160, 320, 640, 960, 1600, 2560, 4096],
      },
    });

    const resolved = resolveEmbeddedCueBytes(new TextEncoder().encode(UTF8_CUE), 10_000);
    expect(resolved.status).toBe("ok");
    if (resolved.status !== "ok") {
      return;
    }

    const replanned = replanCommandForEmbeddedCue(
      base,
      "disc.flac",
      resolved.sheet,
      resolved.cueFile,
      {
        discNumber: 2,
      },
    );
    expect(replanned.allowEmbeddedCue).toBe(false);
    expect(replanned.artifacts).toHaveLength(4);
    expect(replanned.ingestPlan?.useSourceMetadata).toBe(false);
    expect(replanned.ingestPlan?.album.title).toBe("Album Title");
    expect(replanned.ingestPlan?.album.artistNames).toEqual(["Album Artist"]);
    expect(replanned.ingestPlan?.discCatalog).toBe("4988001234567");
    expect(replanned.ingestPlan?.tracks).toHaveLength(2);
    expect(replanned.ingestPlan?.tracks[0]?.title).toBe("Opening");
    expect(replanned.ingestPlan?.tracks[0]?.discNumber).toBe(2);
    expect(replanned.ingestPlan?.tracks[0]?.isrc).toBe("JPTST2400001");
    expect(replanned.ingestPlan?.tracks[1]?.title).toBe("Second");
    expect(replanned.ingestPlan?.tracks[1]?.artistNames).toEqual(["Album Artist"]);
  });
});
