import type { PublicLibraryEntity } from "@streamist/core/library";
import {
  libraryIndexOf,
  partOfLibrary,
  selectTracks,
  type LibraryIndex,
  type LibraryPart,
  type LibraryView,
  type LibraryViewOptions,
} from "@streamist/core/library-part";
import {
  playbackSummary,
  playerView,
  playerViewTrackIds,
  type PlayerView,
} from "@streamist/core/playback";

import type { LibraryDurableObject } from "./durable-object.ts";
import { nativeMediaJson, nativeMediaOrigin } from "./media.ts";
import { listProfiles, projectedLibrary, requestedProfile } from "./profiles.ts";
import {
  libraryIndex,
  publicLibraryEntities,
  publicLibraryPart,
  publicLibrarySnapshot,
  readTrackDetails,
} from "./public-library.ts";
import countLibraryEntities from "./queries/snapshot/count-library-entities.sql";
import getLibraryState from "./queries/snapshot/get-library-state.sql";
import hasLiveEntity from "./queries/snapshot/has-live-entity.sql";
import type { BootstrapMetadata } from "./routes.ts";
import {
  KV_VALUE_SAFE_BYTES,
  SNAPSHOT_CACHE_TTL_SECONDS,
  type LibraryCaller,
  type SnapshotLoadResult,
  type SnapshotParts,
} from "./types.ts";

/** Target chunk size (characters) for streaming and native-URL rewriting of library snapshots. */
const PART_CHARACTERS = 512 * 1024;

/** Entity count threshold below which the full library is returned even when `view` is specified. */
const WHOLE_LIBRARY_ENTITIES = 300;

const NEWLINE = "\n".charCodeAt(0);

const SNAPSHOT_PREFIX = '{"ok":true,"data":';

export function currentSnapshotState(lib: LibraryDurableObject): {
  revision: number;
  updatedAt: number;
} {
  const row = getLibraryState.runSync(lib.sql);
  return {
    revision: row?.revision ?? 0,
    updatedAt: row?.updated_at ?? 0,
  };
}

/**
 * Streams the library snapshot as JSON. When `view` is provided for SSR and the library exceeds
 * `WHOLE_LIBRARY_ENTITIES`, returns only the partial slice needed for that view.
 */
export async function serveSnapshot(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  view?: LibraryView,
  options: LibraryViewOptions = {},
  bootstrap?: BootstrapMetadata,
): Promise<Response> {
  const startedAt = performance.now();
  const { userId } = caller;
  const profile = requestedProfile(lib, caller);
  const state = currentSnapshotState(lib);
  const revision = state.revision;
  // Capture profiles before awaiting KV, on the same revision as the selected profile.
  const metadata = bootstrap
    ? {
        session: {
          ...bootstrap.session,
          revision,
          user: {
            ...bootstrap.session.user,
            revision,
          },
        },
        profiles: listProfiles(lib, caller).data,
        playback: bootstrap.overview ? playbackSummary(bootstrap.overview.session) : null,
        player: undefined as PlayerView | null | undefined,
      }
    : null;
  /** Populates `metadata.player` from playback hub state when available. */
  const addPlayer = (
    index: LibraryIndex,
    entitiesOf: ((ids: ReadonlySet<string>) => PublicLibraryEntity[]) | null,
  ) => {
    const overview = bootstrap?.overview;
    if (!metadata || !overview) {
      return;
    }
    const player = playerView(overview, index);
    metadata.player = player;
    if (!player) {
      return;
    }
    // Omit redundant player entities when returning the full library snapshot.
    if (entitiesOf) {
      player.entities = entitiesOf(selectTracks(index, playerViewTrackIds(player)));
    }
    if (view === "now-playing") {
      const details = readTrackDetails(lib, player.current.trackId);
      if (details.ok) {
        const { comment, lyrics } = details.data;
        player.text = { comment, lyrics };
      }
    }
  };
  const respond = (parts: SnapshotParts, source: string) =>
    new Response(partsBody(parts, nativeMediaOrigin(caller), metadata), {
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
    if (metadata?.playback) {
      const visible = new Set(
        entities.filter((entity) => entity.entityType === "track").map((track) => track.id),
      );
      const { currentTrackId, playing, trackIds } = metadata.playback;
      const current = currentTrackId && visible.has(currentTrackId) ? currentTrackId : null;
      metadata.playback = {
        ...metadata.playback,
        currentTrackId: current,
        playing: current !== null && playing,
        trackIds: trackIds.filter((id) => visible.has(id)),
      };
    }
    const partial = view !== undefined && entities.length > WHOLE_LIBRARY_ENTITIES;
    addPlayer(
      libraryIndexOf(entities),
      partial ? (ids) => entities.filter(({ id }) => ids.has(id)) : null,
    );
    if (partial) {
      const shown = partOfLibrary(entities, view, options);
      return respond(snapshotParts(revision, shown.entities, shown.part), "part");
    }
    return respond(snapshotParts(revision, entities), "profile");
  }
  if (view && isLarge(lib)) {
    const index = libraryIndex(lib);
    addPlayer(index, (ids) => publicLibraryEntities(lib, { ids, imageOwnerId: null }));
    const shown = publicLibraryPart(lib, view, options, index);
    return respond(snapshotParts(revision, shown.entities, shown.part), "part");
  }
  if (metadata && bootstrap?.overview?.session.state) {
    addPlayer(libraryIndex(lib), null);
  } else if (metadata && bootstrap?.overview) {
    metadata.player = null;
  }
  // Cached JSON is streamed unparsed, so scope the KV key to `RELEASE_ID`.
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
  // Release the previous cached snapshot before loading the new one to stay within DO memory limits.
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
  const { count } = countLibraryEntities.runSync(lib.sql, {
    maxRows: WHOLE_LIBRARY_ENTITIES + 1,
  });
  return count > WHOLE_LIBRARY_ENTITIES;
}

/** Serializes the library as newline-delimited JSON chunks without allocating one full string. */
function snapshotParts(
  revision: number,
  entities: readonly PublicLibraryEntity[],
  part?: LibraryPart,
): SnapshotParts {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  let text = `${SNAPSHOT_PREFIX}{"revision":${String(revision)},"entities":[\n`;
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

/** Splits a cached snapshot buffer at newline boundaries matching `snapshotParts` chunking. */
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

/** Streams snapshot chunks, rewriting relative `/media/` paths to absolute URLs when `origin` is set. */
function partsBody(
  parts: SnapshotParts,
  origin: string | null,
  metadata: object | null,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let next = 0;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (metadata) {
        const json = JSON.stringify(metadata);
        const fields = (origin ? nativeMediaJson(json, origin) : json).slice(1, -1);
        controller.enqueue(encoder.encode(`${SNAPSHOT_PREFIX}{${fields},"library":`));
      }
    },
    pull(controller) {
      let part = parts[next++];
      if (!part) {
        // Close the outer envelope opened in `start`; the cached snapshot already closes `library`.
        if (metadata) {
          controller.enqueue(encoder.encode("}"));
        }
        controller.close();
        return;
      }
      // Strip the cached snapshot's `{"ok":true,"data":` prefix when wrapping it inside the
      // aggregate bootstrap envelope (`snapshotParts` always emits the prefix in the first chunk).
      if (metadata && next === 1) {
        part = part.subarray(SNAPSHOT_PREFIX.length);
      }
      // Copy the chunk before enqueueing so the cached buffer is not detached or mutated.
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
    hasLiveEntity.runSync(lib.sql, {
      entityType,
      entityId,
    })?.present === 1
  );
}
