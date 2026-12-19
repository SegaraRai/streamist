import type { LibraryPart, LibraryView, PublicLibraryEntity } from "@streamist/core";

import type { LibraryDurableObject } from "./durable-object.ts";
import { nativeMediaJson, nativeMediaOrigin } from "./media.ts";
import { projectedLibrary, requestedProfile } from "./profiles.ts";
import { partOfLibrary, publicLibraryPart, publicLibrarySnapshot } from "./public-library.ts";
import {
  KV_VALUE_SAFE_BYTES,
  SNAPSHOT_CACHE_TTL_SECONDS,
  type LibraryCaller,
  type SnapshotLoadResult,
  type SnapshotParts,
} from "./types.ts";

/** A part is sent, and rewritten for a native app, on its own, so it stays small. */
const PART_CHARACTERS = 512 * 1024;

/** A library of fewer entities is always sent whole: little more than one page of a larger one. */
const WHOLE_LIBRARY_ENTITIES = 300;

const NEWLINE = "\n".charCodeAt(0);

export function currentSnapshotState(lib: LibraryDurableObject): {
  revision: number;
  updatedAt: number;
} {
  const row = [
    ...lib.sql.exec<{ revision: number; updated_at: number }>(
      "SELECT revision, updated_at FROM library_state WHERE singleton = 1",
    ),
  ][0];
  return { revision: row?.revision ?? 0, updatedAt: row?.updated_at ?? 0 };
}

/**
 * The library as JSON. For a page that renders on the server, `view` names what it shows, and a
 * large library is then answered with that part alone.
 */
export async function serveSnapshot(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  view?: LibraryView,
): Promise<Response> {
  const startedAt = performance.now();
  const { userId } = caller;
  const profile = requestedProfile(lib, caller);
  const state = currentSnapshotState(lib);
  const revision = state.revision;
  const respond = (parts: SnapshotParts, source: string) =>
    new Response(partsBody(parts, nativeMediaOrigin(caller)), {
      headers: {
        "cache-control": "private, no-store",
        "content-type": "application/json; charset=utf-8",
        "server-timing": `snapshot;dur=${(performance.now() - startedAt).toFixed(1)}`,
        "x-streamist-snapshot-cache": source,
        "x-streamist-revision": String(revision),
        "x-streamist-profile-id": profile.id,
      },
    });
  if (profile.kind === "managed") {
    const entities = projectedLibrary(lib, profile);
    if (view && entities.length > WHOLE_LIBRARY_ENTITIES) {
      const shown = partOfLibrary(entities, view);
      return respond(snapshotParts(revision, shown.entities, shown.part), "part");
    }
    return respond(snapshotParts(revision, entities), "profile");
  }
  if (view && isLarge(lib)) {
    const shown = publicLibraryPart(lib, view);
    return respond(snapshotParts(revision, shown.entities, shown.part), "part");
  }
  // The stored JSON is sent unparsed, so only the release that wrote it may read it back.
  const release = lib.env.RELEASE_ID?.trim() || "local";
  const key = `user:${userId}:library-snapshot:${release}:${revision}-${state.updatedAt}`;
  if (lib.deliveredSnapshotCache?.key === key) {
    return respond(lib.deliveredSnapshotCache.parts, "memory");
  }
  const inFlight =
    lib.deliveredSnapshotInFlight?.key === key
      ? lib.deliveredSnapshotInFlight.value
      : loadDeliveredSnapshot(lib, key, revision);
  lib.deliveredSnapshotInFlight = { key, value: inFlight };
  try {
    const loaded = await inFlight;
    return respond(loaded.parts, loaded.source);
  } finally {
    if (lib.deliveredSnapshotInFlight?.value === inFlight) {
      lib.deliveredSnapshotInFlight = null;
    }
  }
}

async function loadDeliveredSnapshot(
  lib: LibraryDurableObject,
  key: string,
  revision: number,
): Promise<SnapshotLoadResult> {
  // The old revision's is of no use any more, and two would not fit beside each other.
  lib.deliveredSnapshotCache = null;
  const delivered = await lib.env.LIBRARY_CACHE.get(key, {
    type: "arrayBuffer",
    cacheTtl: 300,
  });
  if (delivered) {
    const parts = splitParts(new Uint8Array(delivered));
    lib.deliveredSnapshotCache = { key, parts };
    return { parts, source: "kv" };
  }
  const parts = snapshotParts(revision, publicLibrarySnapshot(lib).entities);
  lib.deliveredSnapshotCache = { key, parts };
  const bytes = parts.reduce((total, part) => total + part.byteLength, 0);
  if (bytes <= KV_VALUE_SAFE_BYTES) {
    lib.ctx.waitUntil(
      lib.env.LIBRARY_CACHE.put(key, joinParts(parts, bytes), {
        expirationTtl: SNAPSHOT_CACHE_TTL_SECONDS,
      }),
    );
  }
  return { parts, source: "origin" };
}

function isLarge(lib: LibraryDurableObject): boolean {
  const [{ count }] = [
    ...lib.sql.exec<{ count: number }>(
      `SELECT COUNT(*) AS count FROM (
         SELECT 1 FROM entities
          WHERE deleted = 0
            AND entity_type IN ('album', 'artist', 'image', 'playlist', 'tag', 'track')
          LIMIT ?)`,
      WHOLE_LIBRARY_ENTITIES + 1,
    ),
  ] as [{ count: number }];
  return count > WHOLE_LIBRARY_ENTITIES;
}

/** The library as JSON, one entity a line, without ever holding all of it as one string. */
function snapshotParts(
  revision: number,
  entities: readonly PublicLibraryEntity[],
  part?: LibraryPart,
): SnapshotParts {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  let text = `{"ok":true,"data":{"revision":${String(revision)},"entities":[\n`;
  for (const [index, entity] of entities.entries()) {
    text += `${JSON.stringify(entity)}${index < entities.length - 1 ? "," : ""}\n`;
    if (text.length >= PART_CHARACTERS) {
      parts.push(encoder.encode(text));
      text = "";
    }
  }
  parts.push(encoder.encode(`${text}]${part ? `,"part":${JSON.stringify(part)}` : ""}}}`));
  return parts;
}

/** Parts of a stored library, split at line ends as `snapshotParts` makes them. */
function splitParts(bytes: Uint8Array): SnapshotParts {
  const parts: Uint8Array[] = [];
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(NEWLINE, Math.min(start + PART_CHARACTERS, bytes.length));
    const end = newline < 0 ? bytes.length : newline + 1;
    parts.push(bytes.subarray(start, end));
    start = end;
  }
  return parts;
}

function joinParts(parts: SnapshotParts, byteLength: number): ArrayBuffer {
  const joined = new Uint8Array(byteLength);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  return joined.buffer;
}

/** Sends the parts one by one, with media paths made absolute for a native app. */
function partsBody(parts: SnapshotParts, origin: string | null): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const part = parts[next++];
      if (!part) {
        controller.close();
        return;
      }
      // The cache keeps the part, so what is sent is a copy.
      controller.enqueue(
        origin ? encoder.encode(nativeMediaJson(decoder.decode(part), origin)) : part.slice(),
      );
    },
  });
}

export function entityExists(
  lib: LibraryDurableObject,
  entityType: string,
  entityId: string,
): boolean {
  return (
    [
      ...lib.sql.exec<{ present: number }>(
        `SELECT 1 AS present FROM entities
          WHERE entity_type = ? AND entity_id = ? AND deleted = 0
          LIMIT 1`,
        entityType,
        entityId,
      ),
    ][0]?.present === 1
  );
}
