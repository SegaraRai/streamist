import { randomUUIDv7 } from "node:crypto";

import { expect, it, vi } from "vite-plus/test";

import type { Env, TransformQueueMessage } from "../src/env.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.env = env;
      this.ctx = ctx;
    }
  },
}));

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

const VALID_CUE = `PERFORMER "Album Artist"
TITLE "Embedded Album"
CATALOG 4988001234567
REM DATE 2025
FILE "CDImage.wav" WAVE
  TRACK 01 AUDIO
    TITLE "First Song"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Second Song"
    PERFORMER "Guest"
    INDEX 01 00:03:00
`;

it("replans an embedded CUE item on cue_detected and resolves ambiguous/invalid CUE on retry", async () => {
  const tokens = new Map<string, string>();
  const { db, library } = await openLibrary({
    env: {
      TRANSFORM_QUEUE: {
        sendBatch: async (
          messages: {
            body: TransformQueueMessage;
          }[],
        ) => {
          for (const { body } of messages) {
            tokens.set(body.itemId, body.dispatchToken!);
          }
        },
      } as unknown as Env["TRANSFORM_QUEUE"],
    },
  });
  const reserve = async (itemId: string) => {
    await library.dispatchCloud();
    return tokens.get(itemId);
  };
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };

    // 1. Valid UTF-8 embedded CUE replans automatically.
    const sourceId = randomUUIDv7();
    const sourceFileId = randomUUIDv7();
    const objectKey = `users/${userId}/sources/${sourceId}/${sourceFileId}`;
    data(
      library.storeUploadedFile(caller, {
        sourceId,
        sourceFileId,
        kind: "audio",
        filename: "disc.flac",
        mediaType: "audio/flac",
        byteSize: 100,
        sha256: null,
        crc32: null,
        objectKey,
        cueBinding: null,
      }),
    );
    const committed = data(
      library.commitSource(caller, {
        sourceId,
        executor: "cloud",
        files: [
          {
            sourceFileId,
            objectKey,
            filename: "disc.flac",
            kind: "audio",
            sha256: null,
            cueBinding: null,
            imageOwner: null,
          },
        ],
        cueSheets: [],
      }),
    );
    expect(committed.queue).toHaveLength(1);
    const initial = committed.queue[0]!;
    expect(initial.allowEmbeddedCue).toBe(true);

    const claim = data(
      library.claimJobItem(committed.job.id, {
        dispatchToken: await reserve(initial.itemId),
        itemId: initial.itemId,
        owner: "workflow:1",
      }),
    );
    expect(claim.claimed).toBe(true);

    const replan = data(
      library.handleEmbeddedCue(committed.job.id, {
        itemId: initial.itemId,
        owner: "workflow:1",
        fence: claim.fence,
        embeddedCueBase64: base64(new TextEncoder().encode(VALID_CUE)),
        audioDurationMs: 10_000,
      }),
    );
    expect(replan.outcome).toBe("replanned");
    if (replan.outcome === "replanned") {
      expect(replan.command.allowEmbeddedCue).toBe(false);
      expect(replan.command.ingestPlan?.tracks).toHaveLength(2);
      expect(replan.command.ingestPlan?.album.title).toBe("Embedded Album");
    }

    // 2. Ambiguous encoding pauses with candidate readings, then retries with chosen encoding.
    const source2 = randomUUIDv7();
    const file2 = randomUUIDv7();
    const key2 = `users/${userId}/sources/${source2}/${file2}`;
    data(
      library.storeUploadedFile(caller, {
        sourceId: source2,
        sourceFileId: file2,
        kind: "audio",
        filename: "sjis.flac",
        mediaType: "audio/flac",
        byteSize: 100,
        sha256: null,
        crc32: null,
        objectKey: key2,
        cueBinding: null,
      }),
    );
    const committed2 = data(
      library.commitSource(caller, {
        sourceId: source2,
        executor: "cloud",
        files: [
          {
            sourceFileId: file2,
            objectKey: key2,
            filename: "sjis.flac",
            kind: "audio",
            sha256: null,
            cueBinding: null,
            imageOwner: null,
          },
        ],
        cueSheets: [],
      }),
    );
    const item2 = committed2.queue[0]!.itemId;
    const claim2 = data(
      library.claimJobItem(committed2.job.id, {
        dispatchToken: await reserve(item2),
        itemId: item2,
        owner: "workflow:2",
      }),
    );
    const prefix = new TextEncoder().encode('TITLE "');
    const sjis = Uint8Array.from([0x93, 0xfa, 0x96, 0x7b]);
    const suffix = new TextEncoder().encode(
      '"\nFILE "disc.wav" WAVE\n  TRACK 01 AUDIO\n    TITLE "Track"\n    INDEX 01 00:00:00\n',
    );
    const sjisCue = new Uint8Array(prefix.length + sjis.length + suffix.length);
    sjisCue.set(prefix, 0);
    sjisCue.set(sjis, prefix.length);
    sjisCue.set(suffix, prefix.length + sjis.length);

    const paused = data(
      library.handleEmbeddedCue(committed2.job.id, {
        itemId: item2,
        owner: "workflow:2",
        fence: claim2.fence,
        embeddedCueBase64: base64(sjisCue),
        audioDurationMs: 10_000,
      }),
    );
    expect(paused).toMatchObject({ outcome: "failed", code: "embedded_cue_encoding_ambiguous" });

    const detail = data(library.job(caller, committed2.job.id));
    expect(detail.status).toBe("failed");
    expect(detail.files[0]?.itemId).toBe(item2);
    expect(detail.files[0]?.embeddedCue?.readings.length).toBeGreaterThan(1);

    db.prepare("UPDATE job_items SET cloud_retries = 3 WHERE item_id = ?").run(item2);
    const retried = data(
      library.retryJob(committed2.job.id, {
        itemId: item2,
        embeddedCue: { mode: "encoding", encoding: "shift_jis" },
      }),
    );
    expect(retried.commands).toHaveLength(1);
    expect(retried.commands[0]?.allowEmbeddedCue).toBe(false);
    expect(retried.commands[0]?.ingestPlan?.album.title).toBe("日本");
    // The server may restart it as often as a new file.
    expect(db.prepare("SELECT cloud_retries FROM job_items WHERE item_id = ?").get(item2)).toEqual({
      cloud_retries: 0,
    });

    // 3. Invalid CUE fails and can be retried with mode: "ignore".
    const source3 = randomUUIDv7();
    const file3 = randomUUIDv7();
    const key3 = `users/${userId}/sources/${source3}/${file3}`;
    data(
      library.storeUploadedFile(caller, {
        sourceId: source3,
        sourceFileId: file3,
        kind: "audio",
        filename: "broken.flac",
        mediaType: "audio/flac",
        byteSize: 100,
        sha256: null,
        crc32: null,
        objectKey: key3,
        cueBinding: null,
      }),
    );
    const committed3 = data(
      library.commitSource(caller, {
        sourceId: source3,
        executor: "cloud",
        files: [
          {
            sourceFileId: file3,
            objectKey: key3,
            filename: "broken.flac",
            kind: "audio",
            sha256: null,
            cueBinding: null,
            imageOwner: null,
          },
        ],
        cueSheets: [],
      }),
    );
    const item3 = committed3.queue[0]!.itemId;
    const claim3 = data(
      library.claimJobItem(committed3.job.id, {
        dispatchToken: await reserve(item3),
        itemId: item3,
        owner: "workflow:3",
      }),
    );
    const invalid = data(
      library.handleEmbeddedCue(committed3.job.id, {
        itemId: item3,
        owner: "workflow:3",
        fence: claim3.fence,
        embeddedCueBase64: base64(new TextEncoder().encode("NOT A VALID CUE")),
        audioDurationMs: 10_000,
      }),
    );
    expect(invalid).toMatchObject({
      outcome: "failed",
      code: "embedded_cue_invalid",
    });

    const ignored = data(
      library.retryJob(committed3.job.id, {
        itemId: item3,
        embeddedCue: {
          mode: "ignore",
        },
      }),
    );
    expect(ignored.commands).toHaveLength(1);
    expect(ignored.commands[0]?.allowEmbeddedCue).toBe(false);
    expect(ignored.commands[0]?.ingestPlan?.useSourceMetadata).toBe(true);
  } finally {
    db.close();
  }
});
