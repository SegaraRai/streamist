import type { TransformCommand } from "@streamist/core/ingest";
import {
  EntitySchema,
  OfflineMutationEnvelopeSchema,
  entityKey,
  type Entity,
} from "@streamist/core/library";
import { mediaTypeForAudioVariant } from "@streamist/core/media";

import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import listImageRefsByOwners from "./queries/entities/list-image-refs-by-owners.sql";
import listRefsByIds from "./queries/entities/list-refs-by-ids.sql";
import listRefsByTypes from "./queries/entities/list-refs-by-types.sql";
import listRefs from "./queries/entities/list-refs.sql";
import readAlbums from "./queries/entities/read-albums.sql";
import readArtists from "./queries/entities/read-artists.sql";
import readAttachments from "./queries/entities/read-attachments.sql";
import readAudioVariants from "./queries/entities/read-audio-variants.sql";
import readImageVariants from "./queries/entities/read-image-variants.sql";
import readImages from "./queries/entities/read-images.sql";
import readPlaylists from "./queries/entities/read-playlists.sql";
import readSourceFiles from "./queries/entities/read-source-files.sql";
import readSources from "./queries/entities/read-sources.sql";
import readTags from "./queries/entities/read-tags.sql";
import readTrackTexts from "./queries/entities/read-track-texts.sql";
import readTracks from "./queries/entities/read-tracks.sql";
import { currentRevision, libraryOwner } from "./store.ts";
import { applyMutationInTransaction } from "./sync.ts";

export type EntityType = Entity["entityType"];
export type TypedEntity<T extends EntityType> = Extract<Entity, { entityType: T }>;

/** Index metadata for a live entity before loading its type-specific table row. */
export interface EntityRef {
  id: string;
  type: string;
  revision: number;
  updated_at: number;
}

/** Maximum entity IDs fetched per SQL query (stays well under the 2 MB parameter binding limit). */
const READ_STEP = 5_000;

const json = (value: string | null): unknown => (value === null ? null : JSON.parse(value));

const releaseDate = (row: { release_date: string | null; release_precision: string | null }) =>
  row.release_date === null
    ? null
    : {
        value: row.release_date,
        precision: row.release_precision,
      };

interface ReadOptions {
  withTexts: boolean;
  /** If set, load entries only for this playlist ID; if null, load entries for all playlists. */
  entriesOf: string | null;
}

/** Per-type table loaders returning type-specific fields for a batch of entity IDs. */
const readers: Partial<
  Record<
    string,
    (lib: LibraryDurableObject, idsJson: string, options: ReadOptions) => { id: string }[]
  >
> = {
  artist: (lib, idsJson) =>
    readArtists
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        name: row.name,
        sortName: row.sort_name,
        nameLanguage: row.name_language,
        description: row.description,
        aliases: row.aliases_json,
        createdAt: row.created_at,
      })),
  tag: (lib, idsJson) =>
    readTags
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
      })),
  source: (lib, idsJson) =>
    readSources
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        filename: row.filename,
        createdAt: row.created_at,
      })),
  album: (lib, idsJson) =>
    readAlbums
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        title: row.title,
        sortTitle: row.sort_title,
        titleLanguage: row.title_language,
        description: row.description,
        releaseDate: releaseDate(row),
        discs: row.discs_json,
        credits: row.credits_json,
        tagIds: row.tag_ids_json,
        createdAt: row.created_at,
      })),
  track: (lib, idsJson, { withTexts }) => {
    const texts = new Map(
      withTexts ? readTrackTexts.runSync(lib.sql, { idsJson }).map((row) => [row.id, row]) : [],
    );
    return readTracks
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => {
        const text = texts.get(row.id);
        return {
          id: row.id,
          title: row.title,
          sortTitle: row.sort_title,
          titleLanguage: row.title_language,
          albumId: row.album_id,
          credits: row.credits_json,
          sourceFileId: row.source_file_id,
          discNumber: row.disc_number,
          trackNumber: row.track_number,
          durationMs: row.duration_ms,
          releaseDate: releaseDate(row),
          genre: row.genre,
          bpm: row.bpm,
          isrc: row.isrc,
          cueRange: json(row.cue_range_json),
          cueFlags: json(row.cue_flags_json),
          pregapFrames: row.pregap_frames,
          postgapFrames: row.postgap_frames,
          tagIds: row.tag_ids_json,
          ...(withTexts && {
            comment: text?.comment ?? null,
            lyrics: text?.lyrics ?? null,
            sourceTags: json(text?.source_tags_json ?? null),
          }),
          createdAt: row.created_at,
        };
      });
  },
  playlist: (lib, idsJson, { entriesOf }) =>
    readPlaylists
      .runSync(lib.sql, {
        idsJson,
        entriesOf,
      })
      .map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        entries: row.entries_json,
        createdAt: row.created_at,
      })),
  image: (lib, idsJson) =>
    readImages
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        name: row.name,
        owner:
          row.album_id !== null
            ? { type: "album", id: row.album_id }
            : row.artist_id !== null
              ? { type: "artist", id: row.artist_id }
              : { type: "playlist", id: row.playlist_id },
        role: row.role,
        sourceFileId: row.source_file_id,
        width: row.width,
        height: row.height,
        palette: json(row.palette_json),
        ...(row.placeholder === null ? {} : { placeholder: row.placeholder }),
        createdAt: row.created_at,
      })),
  attachment: (lib, idsJson) =>
    readAttachments
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        name: row.name,
        albumId: row.album_id,
        sourceFileId: row.source_file_id,
        createdAt: row.created_at,
      })),
  sourceFile: (lib, idsJson) =>
    readSourceFiles
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        sourceId: row.source_id,
        kind: row.kind,
        filename: row.filename,
        mediaType: row.media_type,
        byteSize: row.byte_size,
        sha256: row.sha256,
        crc32: row.crc32,
        objectKey: row.object_key,
        parentSourceFileId: row.parent_source_file_id,
        cueSheetFileId: row.cue_sheet_file_id,
        cueFileIndex: row.cue_file_index,
        cueFileName: row.cue_file_name,
        ...(json(row.media_info_json) as object | null),
        createdAt: row.created_at,
      })),
  audioVariant: (lib, idsJson) =>
    readAudioVariants
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        trackId: row.track_id,
        purpose: row.purpose,
        format: row.format,
        mediaType: mediaTypeForAudioVariant(row.format, row.object_key, row.media_type),
        objectKey: row.object_key,
        byteSize: row.byte_size,
        sha256: row.sha256,
        crc32: row.crc32,
        durationMs: row.duration_ms,
        createdAt: row.created_at,
      })),
  imageVariant: (lib, idsJson) =>
    readImageVariants
      .runSync(lib.sql, {
        idsJson,
      })
      .map((row) => ({
        id: row.id,
        imageId: row.image_id,
        purpose: row.purpose,
        format: row.format,
        mediaType: row.media_type,
        objectKey: row.object_key,
        byteSize: row.byte_size,
        sha256: row.sha256,
        crc32: row.crc32,
        width: row.width,
        height: row.height,
        createdAt: row.created_at,
      })),
};

/**
 * Loads raw unvalidated entity records in `refs` order. When `withTexts` is false, tracks omit
 * `comment`, `lyrics`, and `sourceTags`. With `entriesOf`, other playlists have no entries.
 */
export function entityValues(
  lib: LibraryDurableObject,
  refs: readonly EntityRef[],
  { withTexts = true, entriesOf = null }: Partial<ReadOptions> = {},
): { entityType: string; id: string }[] {
  if (refs.length === 0) {
    return [];
  }
  const userId = libraryOwner(lib);
  const values = new Map<string, object>();
  for (const [type, ofType] of Map.groupBy(refs, (ref) => ref.type)) {
    for (let start = 0; start < ofType.length; start += READ_STEP) {
      const ids = ofType.slice(start, start + READ_STEP).map(({ id }) => id);
      for (const value of readers[type]!(lib, JSON.stringify(ids), { withTexts, entriesOf })) {
        values.set(value.id, value);
      }
    }
  }
  return refs.map((ref) => {
    const value = values.get(ref.id);
    if (!value) {
      throw new Error(`Missing row of ${ref.type} ${ref.id}`);
    }
    return {
      ...value,
      id: ref.id,
      entityType: ref.type,
      userId,
      revision: ref.revision,
      updatedAt: new Date(ref.updated_at).toISOString(),
    };
  });
}

export function readEntities(lib: LibraryDurableObject, refs: readonly EntityRef[]): Entity[] {
  return entityValues(lib, refs).map((value) => EntitySchema.parse(value));
}

export function activeEntities(lib: LibraryDurableObject): Entity[] {
  return readEntities(lib, listRefs.runSync(lib.sql));
}

/** Returns live entity index records for `types`, ordered by last modification. */
export function refsOfTypes(lib: LibraryDurableObject, types: readonly EntityType[]): EntityRef[] {
  return listRefsByTypes.runSync(lib.sql, { typesJson: JSON.stringify(types) });
}

export function refsOfIds(lib: LibraryDurableObject, ids: Iterable<string>): EntityRef[] {
  // Pass IDs as a single JSON binding to stay within the Durable Object 100-parameter limit.
  return listRefsByIds.runSync(lib.sql, { idsJson: JSON.stringify([...ids]) });
}

export function entitiesByKeys(
  lib: LibraryDurableObject,
  keys: readonly {
    entityType: EntityType;
    entityId: string;
  }[],
): Entity[] {
  if (keys.length === 0) {
    return [];
  }
  const asked = new Set(keys.map(({ entityType, entityId }) => entityKey(entityType, entityId)));
  return readEntities(
    lib,
    refsOfIds(
      lib,
      keys.map(({ entityId }) => entityId),
    ).filter(({ type, id }) => asked.has(entityKey(type, id))),
  );
}

export function libraryEntity<T extends EntityType>(
  lib: LibraryDurableObject,
  entityType: T,
  entityId: string,
): TypedEntity<T> | undefined {
  return entitiesByKeys(lib, [{ entityType, entityId }])[0] as TypedEntity<T> | undefined;
}

export function entitiesByTypes(lib: LibraryDurableObject, types: readonly EntityType[]): Entity[] {
  return types.length === 0 ? [] : readEntities(lib, refsOfTypes(lib, types));
}

/** Returns live image entities for the whole library, or filtered to `ownerIds`. */
export function storedImages(
  lib: LibraryDurableObject,
  ownerIds?: readonly string[],
): TypedEntity<"image">[] {
  return readEntities(
    lib,
    ownerIds
      ? listImageRefsByOwners.runSync(lib.sql, {
          ownerIdsJson: JSON.stringify(ownerIds),
        })
      : refsOfTypes(lib, ["image"]),
  ) as TypedEntity<"image">[];
}

export function materializeEntities(
  lib: LibraryDurableObject,
  command: TransformCommand,
  entities: unknown[],
  now: string,
): void {
  const priority = (candidate: unknown): number => {
    if (!candidate || typeof candidate !== "object" || !("entityType" in candidate)) {
      return 1;
    }
    const entityType = (candidate as { entityType: string }).entityType;
    if (entityType === "artist" || entityType === "album" || entityType === "playlist") {
      return 0;
    }
    if (entityType === "image" || entityType === "attachment") {
      return 2;
    }
    if (entityType === "audioVariant" || entityType === "imageVariant") {
      return 3;
    }
    return 1;
  };
  for (const candidate of entities.toSorted((left, right) => priority(left) - priority(right))) {
    const entity = EntitySchema.parse(candidate);
    const receipt = applyMutationInTransaction(
      lib,
      OfflineMutationEnvelopeSchema.parse({
        mutationId: uuidV7(),
        deviceId: command.itemId,
        userId: command.userId,
        baseRevision: currentRevision(lib),
        createdAt: now,
        operation: {
          type: "put",
          entityType: entity.entityType,
          entityId: entity.id,
          value: entity,
        },
      }),
      command.userId,
    ) as { outcome?: string };
    if (!["applied", "duplicate"].includes(receipt.outcome ?? "")) {
      throw new Error(`Failed to materialize ${entityKey(entity.entityType, entity.id)}`);
    }
  }
}
