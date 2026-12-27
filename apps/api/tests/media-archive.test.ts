import { randomUUIDv7 } from "node:crypto";

import { CreateMediaArchiveResponseSchema, type MediaArchiveLink } from "@streamist/core/api";
import { crc32 } from "@streamist/core/crc32";
import { plannedArtifacts } from "@streamist/core/ingest";
import type { ImagePalette } from "@streamist/core/library";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { materializeIngest } from "../src/library/ingest.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { sha256 } from "../src/utils.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";
import { audioAnalysis, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: Object,
}));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

const { app } = await import("../src/index.ts");

const encoder = new TextEncoder();
const palette: ImagePalette = {
  algorithm: "oklab-kmeans-v1",
  dominant: "#223344",
  accent: "#88ccaa",
  swatches: [
    {
      hex: "#88ccaa",
      population: 1,
      x: 0.5,
      y: 0.5,
      lightness: 0.7,
      chroma: 0.1,
      hue: 160,
    },
  ],
};

// Workers' FixedLengthStream checks the length a response declared; tests pass the bytes through.
const runtime = globalThis as { FixedLengthStream?: unknown };
beforeAll(() => {
  runtime.FixedLengthStream = class {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<Uint8Array>;
    constructor() {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      this.readable = readable;
      this.writable = writable;
    }
  };
});
afterAll(() => {
  delete runtime.FixedLengthStream;
});

/** An album with one track: its original, its encoded variant and its embedded artwork. */
async function importAlbum() {
  const { db, library } = await openLibrary();
  const userId = randomUUIDv7();
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const objects = new Map<string, Uint8Array>();
  const sourceId = randomUUIDv7();
  const sourceFileId = randomUUIDv7();
  const audio = {
    sourceFileId,
    objectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
    filename: "take.flac",
    kind: "audio" as const,
  };
  const original = encoder.encode("original audio");
  objects.set(audio.objectKey, original);
  data(
    library.storeUploadedFile(caller, {
      ...audio,
      sourceId,
      mediaType: "audio/flac",
      byteSize: original.length,
      sha256: "a".repeat(64),
      crc32: crc32(original),
      cueBinding: null,
    }),
  );
  const { job } = data(
    library.commitSource(caller, {
      sourceId,
      executor: "cloud",
      files: [{ ...audio, sha256: "a".repeat(64), cueBinding: null, imageOwner: null }],
      cueSheets: [],
    }),
  );
  const command = data(library.jobItems(job.id)).items[0]!.command;
  // The file embeds one picture: the outputs of the others are discarded.
  const artifacts = plannedArtifacts(command).map((artifact) => {
    if (artifact.spec.kind !== "audio" && artifact.spec.picture > 0) {
      return {
        outcome: "discarded" as const,
        artifactId: artifact.artifactId,
      };
    }
    const bytes = encoder.encode(`${artifact.spec.kind} ${artifact.artifactId}`);
    objects.set(artifact.destinationObjectKey, bytes);
    return {
      outcome: "ready" as const,
      artifactId: artifact.artifactId,
      objectKey: artifact.destinationObjectKey,
      byteSize: bytes.length,
      sha256: "b".repeat(64),
      crc32: crc32(bytes),
      ...(artifact.spec.kind === "audio"
        ? { durationMs: 1_000, analysis: audioAnalysis() }
        : artifact.spec.kind === "image"
          ? { width: Math.min(artifact.spec.width, 600), height: 600, palette }
          : {}),
    };
  });
  library.ctx.storage.transactionSync(() =>
    materializeIngest(library, command, artifacts, undefined, undefined, [
      {
        picture: 0,
        sha256: "c".repeat(64),
        mediaType: "image/png",
        kind: "front_cover",
      },
    ]),
  );
  const albumId = db.prepare("SELECT id FROM albums").get()?.id as string;
  return {
    library,
    caller,
    userId,
    albumId,
    objects,
  };
}

/** The names and contents the central directory of a classic ZIP lists. */
function zipFiles(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x0605_4b50);
  const files = new Map<string, Uint8Array>();
  let at = view.getUint32(end + 16, true);
  for (let index = 0; index < view.getUint16(end + 10, true); index++) {
    const nameLength = view.getUint16(at + 28, true);
    const size = view.getUint32(at + 24, true);
    const offset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const start =
      offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    const content = bytes.subarray(start, start + size);
    expect(crc32(content)).toBe(view.getUint32(at + 16, true));
    files.set(name, content);
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}

it("lays out an album's files with their recorded CRC-32s", async () => {
  const { library, caller, albumId } = await importAlbum();
  const plan = data(library.mediaArchive(caller, { ids: [albumId], quality: "original" }));
  expect(plan.files.map(({ name }) => name.replace(/^[^/]*\//u, ""))).toEqual([
    expect.stringMatching(/^\d{2} .+\.flac$/u),
    expect.stringMatching(/^cover\.\w+$/u),
  ]);
  expect(plan.files[0]).toMatchObject({ crc32: crc32(encoder.encode("original audio")) });
  expect(library.mediaArchive(caller, { ids: ["nothing"], quality: "original" })).toMatchObject({
    ok: false,
    status: 404,
  });
});

it("streams the archive a link was made for, and only until it expires", async () => {
  const { library, userId, albumId, objects } = await importAlbum();
  const accountsDb = openAccountsDb();
  const bearerToken = "a".repeat(43);
  const tokenHash = await sha256(bearerToken);
  const now = Date.now();
  accountsDb
    .prepare(
      `INSERT INTO users (id, username, display_name, durable_object_name, created_at, updated_at, locale, is_owner)
       VALUES (?, 'owner', 'Owner', 'owner', 0, 0, 'en', 1)`,
    )
    .run(userId);
  accountsDb
    .prepare(
      `INSERT INTO oauth_grants (id, user_id, client_id, scope, created_at)
       VALUES ('grant', ?, 'streamist-cli', 'library:read', 0)`,
    )
    .run(userId);
  accountsDb
    .prepare(
      "INSERT INTO oauth_access_tokens (token_hash, grant_id, expires_at) VALUES (?, 'grant', ?)",
    )
    .run(tokenHash, now + 60_000);
  try {
    const env = {
      APP_ORIGIN: "https://streamist.example",
      ACCOUNTS: fakeD1(accountsDb),
      LIBRARIES: { getByName: () => library },
      MEDIA: {
        get: async (key: string) => {
          const bytes = objects.get(key);
          return bytes
            ? {
                size: bytes.length,
                body: new ReadableStream({
                  start(controller) {
                    controller.enqueue(bytes);
                    controller.close();
                  },
                }),
              }
            : null;
        },
      },
    } as unknown as Env;

    const created = await app.request(
      "https://streamist.example/api/media/archives",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          ids: [albumId],
          quality: "original",
        }),
      },
      env,
    );
    expect(created.status).toBe(200);
    const { data: link } = CreateMediaArchiveResponseSchema.parse(await created.json()) as {
      data: MediaArchiveLink;
    };
    expect(link.url).toMatch(/^https:\/\/streamist\.example\/api\/media\/archives\/[\w-]{43}$/u);
    expect(link.fileCount).toBe(2);
    // Only a hash of the token is stored.
    const stored = accountsDb.prepare("SELECT token_hash FROM media_archive_links").get() as {
      token_hash: string;
    };
    expect(stored.token_hash).not.toBe(link.url.split("/").at(-1));

    // The link needs no credentials of its own.
    const response = await app.request(link.url, {}, env);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain(".zip");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.length).toBe(link.byteSize);
    expect(Number(response.headers.get("content-length"))).toBe(link.byteSize);
    const files = zipFiles(bytes);
    expect(files.size).toBe(2);
    const track = [...files].find(([name]) => name.endsWith(".flac"));
    expect(new TextDecoder().decode(track?.[1])).toBe("original audio");

    accountsDb.prepare("UPDATE media_archive_links SET expires_at = ?").run(Date.now() - 1);
    expect((await app.request(link.url, {}, env)).status).toBe(404);
    expect(
      (await app.request("https://streamist.example/api/media/archives/x", {}, env)).status,
    ).toBe(404);
  } finally {
    accountsDb.close();
  }
});
