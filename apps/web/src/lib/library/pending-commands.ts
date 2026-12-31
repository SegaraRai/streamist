import type { PublicLibraryEntity, PublicPlaylist } from "@streamist/core/library";
import {
  LibraryCommandEnvelopeSchema,
  type LibraryCommand,
  type LibraryCommandEnvelope,
} from "@streamist/core/management";
import { reorder } from "@streamist/core/ordering";

type PlaylistEntry = PublicPlaylist["entries"][number];

const PENDING_ENTRY = "pending-";

/** Command fields that reference target entity IDs. */
const EDITED: ReadonlySet<string> = new Set([
  "albumId",
  "artistId",
  "attachmentId",
  "playlistId",
  "tagId",
  "trackId",
]);

/** Returns whether `entryId` is a client-generated placeholder awaiting a server-assigned ID. */
export function isPendingEntry(entryId: string): boolean {
  return entryId.startsWith(PENDING_ENTRY);
}

/**
 * Filters queued commands to those matching the current schema. Commands queued by older versions
 * remain in the queue for the server to handle when flushed.
 */
export function readableCommands(pending: readonly unknown[]): LibraryCommandEnvelope[] {
  return pending.flatMap((envelope) => {
    const parsed = LibraryCommandEnvelopeSchema.safeParse(envelope);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * Applies pending offline commands optimistically to a library entity list. Server-resolved
 * mutations (such as merges and image updates) take effect after the next sync.
 */
export function applyPendingCommands(
  entities: readonly PublicLibraryEntity[],
  pending: readonly LibraryCommandEnvelope[],
): PublicLibraryEntity[] {
  return pending.reduce(
    (library, envelope) => applyCommand(library, envelope.command, envelope),
    [...entities],
  );
}

/** Result of applying pending commands: created/modified entities and deleted entity IDs. */
export interface PendingChanges {
  readonly entities: readonly PublicLibraryEntity[];
  readonly deleted: readonly string[];
}

/** Applies `pending` commands to the `entities` selected by `entitiesToEdit` and returns the diff. */
export function pendingChanges(
  entities: readonly PublicLibraryEntity[],
  pending: readonly LibraryCommandEnvelope[],
): PendingChanges {
  const before = new Map<string, PublicLibraryEntity>(entities.map((each) => [each.id, each]));
  const after = applyPendingCommands(entities, pending);
  const left = new Set<string>(after.map(({ id }) => id));
  return {
    entities: after.filter((entity) => before.get(entity.id) !== entity),
    deleted: [...before.keys()].filter((id) => !left.has(id)),
  };
}

/**
 * Selects all entities required by `pendingChanges`: direct `ids` plus any entities belonging to,
 * tagged with, or referencing `referred`.
 */
export function entitiesToEdit(pending: readonly LibraryCommandEnvelope[]): {
  ids: string[];
  referred: string[];
} {
  const ids = new Set<string>();
  const referred = new Set<string>();
  for (const { command } of pending) {
    switch (command.type) {
      case "track.delete":
        referred.add(command.trackId);
        break;
      case "album.delete":
      case "album.tags.moveToTracks":
        referred.add(command.albumId);
        break;
      case "tag.delete":
        referred.add(command.tagId);
        break;
      default:
    }
    for (const [name, value] of Object.entries(command)) {
      if (command.type === "track.batchUpdate" && name === "trackIds") {
        for (const id of command.trackIds) {
          ids.add(id);
        }
      } else if (EDITED.has(name) && typeof value === "string") {
        ids.add(value);
      }
    }
  }
  return {
    ids: [...ids],
    referred: [...referred],
  };
}

function applyCommand(
  entities: PublicLibraryEntity[],
  command: LibraryCommand,
  { commandId, baseRevision, createdAt }: LibraryCommandEnvelope,
): PublicLibraryEntity[] {
  const without = (...ids: string[]) => entities.filter(({ id }) => !ids.includes(id));
  const patch = (id: string, values: object) => {
    const changed = Object.fromEntries(
      Object.entries(values).filter(([, value]) => value !== undefined),
    );
    return entities.map((entity) =>
      entity.id === id ? { ...entity, ...changed, updatedAt: createdAt } : entity,
    );
  };
  const entries = (id: string, change: (current: PlaylistEntry[]) => PlaylistEntry[]) =>
    entities.map((entity) =>
      entity.entityType === "playlist" && entity.id === id
        ? { ...entity, entries: change(entity.entries), updatedAt: createdAt }
        : entity,
    );
  const added = (trackIds: readonly PlaylistEntry["trackId"][]) =>
    trackIds.map((trackId, index) => ({
      id: `${PENDING_ENTRY}${commandId}-${String(index)}` as PlaylistEntry["id"],
      trackId,
    }));

  switch (command.type) {
    case "playlist.create":
      return [
        ...without(command.playlistId),
        {
          entityType: "playlist",
          id: command.playlistId,
          title: command.title,
          description: command.description ?? "",
          entries: added(command.trackIds),
          artwork: null,
          revision: baseRevision,
          createdAt,
          updatedAt: createdAt,
        },
      ];
    case "playlist.update":
      return patch(command.playlistId, command.patch);
    case "playlist.delete":
      return without(command.playlistId);
    case "playlist.tracks.add":
      return entries(command.playlistId, (current) => [...current, ...added(command.trackIds)]);
    case "playlist.entries.remove":
      return entries(command.playlistId, (current) =>
        current.filter(({ id }) => !command.entryIds.includes(id)),
      );
    case "playlist.entries.reorder":
      return entries(command.playlistId, (current) => {
        const byId = new Map(current.map((entry) => [entry.id, entry]));
        const { entryId, beforeId, afterId } = command;
        // Skip local reorder if the playlist was modified on another device; the server resolves it.
        if ([entryId, beforeId, afterId].some((id) => id !== undefined && !byId.has(id))) {
          return current;
        }
        return reorder([...byId.keys()], {
          itemId: entryId,
          beforeId,
          afterId,
        }).flatMap((id) => byId.get(id) ?? []);
      });
    case "track.update":
      return patch(command.trackId, command.patch);
    case "track.batchUpdate": {
      const targets = new Set<string>(command.trackIds);
      const removed = new Set(command.patch.removeTagIds ?? []);
      const addedTags = command.patch.addTagIds ?? [];
      return entities.map((entity) => {
        if (entity.entityType !== "track" || !targets.has(entity.id)) {
          return entity;
        }
        const tagIds =
          addedTags.length > 0 || removed.size > 0
            ? [...new Set([...entity.tagIds.filter((id) => !removed.has(id)), ...addedTags])]
            : entity.tagIds;
        return {
          ...entity,
          tagIds,
          ...(command.patch.genre !== undefined ? { genre: command.patch.genre } : {}),
          ...(command.patch.releaseDate !== undefined
            ? { releaseDate: command.patch.releaseDate }
            : {}),
          ...(command.patch.credits !== undefined ? { credits: command.patch.credits } : {}),
        };
      });
    }
    case "track.delete":
      return withoutTracks(entities, new Set([command.trackId]));
    case "album.update":
      return patch(command.albumId, command.patch);
    case "album.tags.moveToTracks": {
      const moving = new Set(command.tagIds);
      return entities.map((entity) => {
        if (entity.entityType === "album" && entity.id === command.albumId) {
          return {
            ...entity,
            tagIds: entity.tagIds.filter((id) => !moving.has(id)),
          };
        }
        if (entity.entityType === "track" && entity.albumId === command.albumId) {
          return {
            ...entity,
            tagIds: [...new Set([...entity.tagIds, ...command.tagIds])],
          };
        }
        return entity;
      });
    }
    case "album.delete":
      return withoutTracks(
        entities.filter(
          (entity) =>
            entity.id !== command.albumId &&
            !(entity.entityType === "attachment" && entity.albumId === command.albumId),
        ),
        new Set(
          entities.flatMap((entity) =>
            entity.entityType === "track" && entity.albumId === command.albumId ? [entity.id] : [],
          ),
        ),
      );
    // Created inline from an editor combobox so the new entity is immediately selectable.
    case "artist.create":
      return [
        ...without(command.artistId),
        {
          entityType: "artist",
          id: command.artistId,
          name: command.name,
          aliases: command.aliases,
          sortName: null,
          nameLanguage: null,
          description: command.description ?? "",
          artwork: null,
          heroBackground: null,
          revision: baseRevision,
          createdAt,
          updatedAt: createdAt,
        },
      ];
    case "album.create":
      return [
        ...without(command.albumId),
        {
          entityType: "album",
          id: command.albumId,
          title: command.title,
          sortTitle: null,
          titleLanguage: null,
          description: "",
          releaseDate: command.releaseDate,
          discs: command.discs,
          credits: command.credits,
          tagIds: [],
          artwork: null,
          analysis: {
            integratedLufs: null,
            truePeakDbtp: null,
            trackCount: 0,
          },
          revision: baseRevision,
          createdAt,
          updatedAt: createdAt,
        },
      ];
    case "artist.update":
      return patch(command.artistId, command.patch);
    case "attachment.update":
      return patch(command.attachmentId, command.patch);
    case "attachment.move":
      return patch(command.attachmentId, {
        albumId: command.albumId,
      });
    case "attachment.delete":
      return without(command.attachmentId);
    case "tag.create":
      return [
        ...without(command.tagId),
        {
          entityType: "tag",
          id: command.tagId,
          name: command.name,
          revision: baseRevision,
          createdAt,
          updatedAt: createdAt,
        },
      ];
    case "tag.update":
      return patch(command.tagId, command.patch);
    case "tag.delete":
      return without(command.tagId).map((entity) =>
        (entity.entityType === "track" || entity.entityType === "album") &&
        entity.tagIds.includes(command.tagId)
          ? { ...entity, tagIds: entity.tagIds.filter((id) => id !== command.tagId) }
          : entity,
      );
    default:
      return entities;
  }
}

function withoutTracks(
  entities: readonly PublicLibraryEntity[],
  trackIds: ReadonlySet<string>,
): PublicLibraryEntity[] {
  return entities.flatMap((entity) => {
    if (entity.entityType === "track" && trackIds.has(entity.id)) {
      return [];
    }
    return entity.entityType === "playlist"
      ? { ...entity, entries: entity.entries.filter(({ trackId }) => !trackIds.has(trackId)) }
      : entity;
  });
}
