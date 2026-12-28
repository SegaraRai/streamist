import { randomUUIDv7 } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { serialize, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { packIds } from "@streamist/core/playback";

import type { Env } from "../../src/env.ts";
import {
  artistsNamed,
  contextTrackIds,
  libraryPart,
  libraryStretch,
  similarCollections,
  trackIds,
} from "../../src/library/parts.ts";
import { publicLibraryEntities, publicLibrarySnapshot } from "../../src/library/public-library.ts";
import { LibraryScope } from "../../src/library/scope.ts";
import { refreshTexts } from "../../src/library/texts.ts";
import type { LibraryCaller } from "../../src/library/types.ts";
import { visibilityPreview } from "../../src/library/visibility-preview.ts";
import { data, libraryObjectKeys, openLibrary } from "../../tests/library-fixtures.ts";
import { openSandbox } from "../../tests/sandbox-fixtures.ts";
import { fillLibrary } from "./library.ts";

/** One line of the report. `limit` is Cloudflare's, in the same unit. */
export interface Measurement {
  name: string;
  value: number;
  unit: "ms" | "MB";
  limit?: number;
}

const DATABASE_LIMIT_MB = 10_000;
const MEMORY_LIMIT_MB = 128;
const RPC_LIMIT_MB = 33.5;
/** Entities serialized at a time: a large library whole passes the limits of V8's buffers. */
const SERIALIZED_AT_ONCE = 20_000;

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

function memoryMb(): number {
  collectGarbage();
  collectGarbage();
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return (heapUsed + arrayBuffers) / 1e6;
}

function databaseMb(db: DatabaseSync): number {
  const { bytes } = db
    .prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size")
    .get() as { bytes: number };
  return bytes / 1e6;
}

/** A bucket that holds `keys`, listed a thousand at a time as R2 does. */
function bucketOf(keys: string[]) {
  const sorted = keys.toSorted();
  return {
    async list({ cursor = "0" }: { cursor?: string }) {
      const start = Number(cursor);
      const next = start + 1_000;
      return {
        objects: sorted.slice(start, next).map((key) => ({
          key,
        })),
        truncated: next < sorted.length,
        cursor: String(next),
      };
    },
  };
}

/** Fills a library with `tracks` tracks and measures what reads much of it. */
export async function measure(tracks: number): Promise<Measurement[]> {
  const results: Measurement[] = [];
  const time = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
    const start = performance.now();
    const result = await run();
    results.push({
      name,
      value: performance.now() - start,
      unit: "ms",
    });
    return result;
  };
  /** Time to make something, and the memory it takes while it is held. */
  const hold = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
    const before = memoryMb();
    const result = await time(name, run);
    results.push({
      name: `${name}: memory held`,
      value: memoryMb() - before,
      unit: "MB",
      limit: MEMORY_LIMIT_MB,
    });
    return result;
  };

  const { db, library } = await openLibrary({
    env: {
      MEDIA: {
        head: async () => ({
          size: 1,
        }),
      },
    } as unknown as Partial<Env>,
  });
  Object.assign(library.ctx.storage, {
    getCurrentBookmark: async () => "",
  });
  const userId = randomUUIDv7();
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const trackId = await fillLibrary(library, userId, tracks);
  results.push({
    name: "library database",
    value: databaseMb(db),
    unit: "MB",
    limit: DATABASE_LIMIT_MB,
  });

  const { entities } = await hold("whole library", () => publicLibrarySnapshot(library));
  let bytes = 0;
  for (let start = 0; start < entities.length; start += SERIALIZED_AT_ONCE) {
    bytes += serialize(entities.slice(start, start + SERIALIZED_AT_ONCE)).byteLength;
  }
  results.push({
    name: "whole sync",
    value: bytes / 1e6,
    unit: "MB",
    limit: RPC_LIMIT_MB,
  });
  library.publicSnapshotCache = null;

  const scope = new LibraryScope(library, caller);
  await time("search texts: written first", () => refreshTexts(library));
  for (const view of ["home", "albums", "artists", "tracks"] as const) {
    await time(`page: ${view}`, () => libraryPart(scope, view));
  }
  for (const query of ["love", "よぞら", "e"]) {
    await time(`page: search for ${query}`, () =>
      libraryPart(scope, "search", {
        query,
      }),
    );
  }
  await hold("play everything", () =>
    contextTrackIds(
      scope,
      {
        kind: "library",
        id: null,
      },
      new Date().toISOString(),
    ),
  );
  const order = await hold("order of everything, for browsers", () =>
    packIds(
      trackIds(scope, {
        of: "library",
      }).ids,
    ),
  );
  results.push({
    name: "order of everything: sent",
    value: order.length / 1e6,
    unit: "MB",
  });
  for (const kind of ["album", "artist"] as const) {
    const {
      ids: [id],
    } = libraryStretch(scope, {
      kinds: [kind],
      offset: 0,
      limit: 1,
    }).stretch;
    await time(`page of one ${kind}`, () => libraryPart(scope, `collection:${id!}`));
    await time(`${kind}s to merge one into`, () =>
      similarCollections(scope, {
        kind,
        id: id!,
        limit: 20,
      }),
    );
  }
  await time("rules of a profile previewed", () =>
    visibilityPreview(scope, {
      defaultVisibility: "hidden",
      rules: [],
      type: "track",
      offset: 0,
      limit: 100,
    }),
  );
  await time("artists by name", () => artistsNamed(scope, ["love", "夜空"]));
  const ids = db.prepare("SELECT id FROM tracks ORDER BY id LIMIT 500").all() as { id: string }[];
  await time("500 tracks by ID", () =>
    publicLibraryEntities(library, {
      ids: new Set(ids.map(({ id }) => id)),
      imageOwnerId: null,
    }),
  );

  const { db: copy, sandbox } = openSandbox(library);
  const catchUp = () =>
    sandbox.catchUp({
      library: "library",
      caller,
    });
  await time("SQL copy: first sync", catchUp);
  results.push({
    name: "SQL copy: database",
    value: databaseMb(copy),
    unit: "MB",
    limit: DATABASE_LIMIT_MB,
  });
  const edit = (title: string) =>
    data(
      library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: {
          type: "track.update",
          trackId,
          patch: {
            title,
          },
        },
      }),
    );
  edit("Renamed");
  await time("SQL copy: sync after one edit", catchUp);
  const revision = library.revision();
  await time("SQL copy: query", async () =>
    data(
      await sandbox.query({
        sql: "SELECT media_type, count(*), sum(byte_size) FROM source_files GROUP BY media_type",
        revision,
      }),
    ),
  );
  copy.close();

  const { id: profileId } = data(
    library.createProfile(caller, {
      name: "Profile",
      defaultVisibility: "visible",
    }),
  );
  const profile = openSandbox(library);
  const catchUpProfile = () =>
    profile.sandbox.catchUp({
      library: "library",
      caller: {
        ...caller,
        profileId,
      },
    });
  const profileScope = new LibraryScope(library, {
    ...caller,
    profileId,
  });
  await time("page of a profile: tracks", () => libraryPart(profileScope, "tracks"));
  await time("page of a profile: search for e", () =>
    libraryPart(profileScope, "search", {
      query: "e",
    }),
  );
  await time("SQL copy of a profile: first sync", catchUpProfile);
  edit("Renamed again");
  await time("SQL copy of a profile: sync after one edit", catchUpProfile);
  profile.db.close();

  Object.assign(library.env.MEDIA, bucketOf(libraryObjectKeys(db)));
  await time("integrity check", async () => data(await library.repair(false, userId)));
  const file = await time("backup", async () => {
    const { body } = await library.backup();
    return new Uint8Array(await new Response(body).arrayBuffer());
  });
  results.push({
    name: "backup: file",
    value: file.byteLength / 1e6,
    unit: "MB",
  });
  const restored = await openLibrary({
    env: {
      BACKUPS: {
        get: async () => ({
          body: new Blob([file]).stream(),
        }),
      },
    } as unknown as Partial<Env>,
  });
  await time("restore", async () => data(await restored.library.loadBackup("backup")));
  restored.db.close();
  db.close();
  return results;
}
