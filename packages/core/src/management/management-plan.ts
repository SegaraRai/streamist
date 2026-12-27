import type { Entity } from "../library/entities.ts";
import { entityKey } from "../library/entity-key.ts";
import { createUuidV7, type UserId } from "../primitives.ts";
import type { LibraryCommand } from "./management.ts";
import { planAlbumCommand } from "./plan/albums.ts";
import { planArtistCommand } from "./plan/artists.ts";
import { planAttachmentCommand } from "./plan/attachments.ts";
import { assertWithinLimits } from "./plan/ceilings.ts";
import { LibraryCommandPlanError, createPlanDraft, type PlannedEntityWrite } from "./plan/draft.ts";
import { planImageCommand } from "./plan/images.ts";
import { planPlaylistCommand } from "./plan/playlists.ts";
import { planTagCommand } from "./plan/tags.ts";
import { planTrackCommand } from "./plan/tracks.ts";

interface LibraryCommandPlan {
  writes: PlannedEntityWrite[];
}

export function planLibraryCommand(
  sourceEntities: readonly Entity[],
  command: LibraryCommand,
  userId: UserId,
  occurredAt: string,
  /** ID generator for newly created playlist entries. */
  createId: () => string = createUuidV7,
): LibraryCommandPlan {
  const draft = createPlanDraft(sourceEntities, userId, occurredAt, createId);
  switch (command.type) {
    case "artist.create":
    case "artist.update":
    case "artist.delete":
    case "artist.merge":
    case "artist.split":
      planArtistCommand(draft, command);
      break;
    case "album.create":
    case "album.update":
    case "album.tags.moveToTracks":
    case "album.delete":
    case "album.merge":
      planAlbumCommand(draft, command);
      break;
    case "playlist.create":
    case "playlist.update":
    case "playlist.delete":
    case "playlist.tracks.add":
    case "playlist.entries.remove":
    case "playlist.entries.reorder":
      planPlaylistCommand(draft, command);
      break;
    case "track.update":
    case "track.batchUpdate":
    case "track.delete":
      planTrackCommand(draft, command);
      break;
    case "image.update":
    case "image.move":
    case "image.delete":
    case "image.role.replace":
    case "artwork.clear":
      planImageCommand(draft, command);
      break;
    case "attachment.update":
    case "attachment.move":
    case "attachment.delete":
      planAttachmentCommand(draft, command);
      break;
    case "tag.create":
    case "tag.update":
    case "tag.delete":
      planTagCommand(draft, command);
      break;
    default:
      command satisfies never;
  }

  assertWithinLimits(sourceEntities, draft.entities.values());
  return {
    writes: [...draft.writes.values()],
  };
}

// Derive the preview from the same writes as execution, without persistence or receipts.
export function previewArtistMerge(
  entities: readonly Entity[],
  command: Extract<LibraryCommand, { type: "artist.merge" }>,
  userId: UserId,
  occurredAt: string,
) {
  const { writes } = planLibraryCommand(entities, command, userId, occurredAt);
  const before = new Map(entities.map((e) => [entityKey(e.entityType, e.id), e]));
  const source = before.get(entityKey("artist", command.sourceArtistId));
  const target = before.get(entityKey("artist", command.targetArtistId));
  if (source?.entityType !== "artist" || target?.entityType !== "artist") {
    throw new LibraryCommandPlanError("artist_not_found");
  }
  const albums = [],
    tracks = [],
    images = [];
  let aliases = target.aliases;
  for (const write of writes) {
    if (write.type !== "put") {
      continue;
    }
    const next = write.entity;
    const old = before.get(entityKey(next.entityType, next.id));
    if (next.entityType === "artist") {
      aliases = next.aliases;
    }
    if (
      (next.entityType === "album" || next.entityType === "track") &&
      (old?.entityType === "album" || old?.entityType === "track")
    ) {
      const changes = {
        id: next.id,
        title: next.title,
        before: {
          credits: old.credits,
        },
        after: {
          credits: next.credits,
        },
      };
      if (next.entityType === "album") {
        albums.push(changes);
      } else {
        tracks.push(changes);
      }
    }
    if (next.entityType === "image" && old?.entityType === "image") {
      images.push({
        id: next.id,
        name: next.name,
        previousRole: old.role,
        role: next.role,
      });
    }
  }
  return {
    removedArtist: {
      id: source.id,
      name: source.name,
      aliases: source.aliases,
      description: source.description,
      sortName: source.sortName,
    },
    retainedArtist: {
      id: target.id,
      name: target.name,
      previousAliases: target.aliases,
      aliases,
    },
    albums: albums.toSorted((a, b) => a.id.localeCompare(b.id)),
    tracks: tracks.toSorted((a, b) => a.id.localeCompare(b.id)),
    images: images.toSorted((a, b) => a.id.localeCompare(b.id)),
  };
}
