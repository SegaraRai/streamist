import type { Entity } from "../../library/entities.ts";
import type { LibraryCommand } from "../management.ts";

/** How entities are found from others that they refer to, or in the last case stand beside. */
export type LibraryRelation =
  /** Tracks of albums. */
  | "albumTracks"
  /** Attachments of albums. */
  | "albumAttachments"
  /** Playlists with an entry of tracks. */
  | "trackPlaylists"
  /** Encoded audio of tracks. */
  | "trackAudioVariants"
  /** Albums and tracks that credit artists. */
  | "creditedWorks"
  /** Albums and tracks that have tags. */
  | "taggedWorks"
  /** Images of albums, artists or playlists. */
  | "ownerImages"
  /** Resized pictures of images. */
  | "imageVariants"
  /** Images that share the owner of images, those themselves too. */
  | "sameOwnerImages";

interface RelatedEntities {
  relation: LibraryRelation;
  /** The IDs that it starts from. */
  of: string[];
  /** Relations to follow from what it finds, which are read as well. */
  followedBy?: LibraryRelation[];
}

/**
 * What a command has to read: all that its plan looks at, so that it is the plan of the whole
 * library. What counts towards a ceiling that the command can pass is part of it.
 */
interface LibraryCommandReadScope {
  /** Types to read whole, which only suits those with few entities. */
  scanTypes: Entity["entityType"][];
  keys: {
    entityType: Entity["entityType"];
    entityId: string;
  }[];
  related: RelatedEntities[];
}

export function libraryCommandReadScope(command: LibraryCommand): LibraryCommandReadScope {
  const scanTypes: LibraryCommandReadScope["scanTypes"] = [];
  const keys: LibraryCommandReadScope["keys"] = [];
  const related: LibraryCommandReadScope["related"] = [];
  switch (command.type) {
    case "artist.create":
      keys.push({
        entityType: "artist",
        entityId: command.artistId,
      });
      break;
    case "album.create":
      keys.push(
        {
          entityType: "album",
          entityId: command.albumId,
        },
        ...command.credits.map((c) => ({
          entityType: "artist" as const,
          entityId: c.artistId,
        })),
      );
      break;
    case "playlist.create":
      keys.push(
        {
          entityType: "playlist",
          entityId: command.playlistId,
        },
        ...command.trackIds.map((entityId) => ({
          entityType: "track" as const,
          entityId,
        })),
      );
      break;
    case "playlist.update":
    case "playlist.entries.remove":
    case "playlist.entries.reorder":
      keys.push({
        entityType: "playlist",
        entityId: command.playlistId,
      });
      break;
    case "playlist.delete":
      keys.push({
        entityType: "playlist",
        entityId: command.playlistId,
      });
      related.push({
        relation: "ownerImages",
        of: [command.playlistId],
        followedBy: ["imageVariants"],
      });
      break;
    case "playlist.tracks.add":
      keys.push(
        {
          entityType: "playlist",
          entityId: command.playlistId,
        },
        ...command.trackIds.map((entityId) => ({
          entityType: "track" as const,
          entityId,
        })),
      );
      break;
    case "track.update":
      keys.push({
        entityType: "track",
        entityId: command.trackId,
      });
      if (command.patch.albumId) {
        keys.push({
          entityType: "album",
          entityId: command.patch.albumId,
        });
      }
      keys.push(
        ...(command.patch.credits ?? []).map(({ artistId: entityId }) => ({
          entityType: "artist" as const,
          entityId,
        })),
        ...(command.patch.tagIds ?? []).map((entityId) => ({
          entityType: "tag" as const,
          entityId,
        })),
      );
      break;
    case "track.batchUpdate":
      keys.push(
        ...command.trackIds.map((entityId) => ({
          entityType: "track" as const,
          entityId,
        })),
        ...(command.patch.credits ?? []).map(({ artistId: entityId }) => ({
          entityType: "artist" as const,
          entityId,
        })),
        ...(command.patch.addTagIds ?? []).map((entityId) => ({
          entityType: "tag" as const,
          entityId,
        })),
      );
      break;
    case "track.delete":
      keys.push({
        entityType: "track",
        entityId: command.trackId,
      });
      related.push(
        {
          relation: "trackPlaylists",
          of: [command.trackId],
        },
        {
          relation: "trackAudioVariants",
          of: [command.trackId],
        },
      );
      break;
    case "album.update":
      keys.push(
        {
          entityType: "album",
          entityId: command.albumId,
        },
        ...(command.patch.credits ?? []).map(({ artistId: entityId }) => ({
          entityType: "artist" as const,
          entityId,
        })),
        ...(command.patch.tagIds ?? []).map((entityId) => ({
          entityType: "tag" as const,
          entityId,
        })),
      );
      break;
    case "album.tags.moveToTracks":
      keys.push(
        {
          entityType: "album",
          entityId: command.albumId,
        },
        ...command.tagIds.map((entityId) => ({
          entityType: "tag" as const,
          entityId,
        })),
      );
      related.push({
        relation: "albumTracks",
        of: [command.albumId],
      });
      break;
    case "album.delete":
      keys.push({
        entityType: "album",
        entityId: command.albumId,
      });
      related.push(
        {
          relation: "albumTracks",
          of: [command.albumId],
          followedBy: ["trackPlaylists", "trackAudioVariants"],
        },
        {
          relation: "ownerImages",
          of: [command.albumId],
          followedBy: ["imageVariants"],
        },
        {
          relation: "albumAttachments",
          of: [command.albumId],
        },
      );
      break;
    case "album.merge":
      keys.push(
        {
          entityType: "album",
          entityId: command.sourceAlbumId,
        },
        {
          entityType: "album",
          entityId: command.targetAlbumId,
        },
      );
      related.push(
        ...(["albumTracks", "ownerImages", "albumAttachments"] as const).map((relation) => ({
          relation,
          of: [command.sourceAlbumId, command.targetAlbumId],
        })),
      );
      break;
    case "artist.update":
      keys.push({
        entityType: "artist",
        entityId: command.artistId,
      });
      break;
    case "artist.delete":
      keys.push({
        entityType: "artist",
        entityId: command.artistId,
      });
      related.push(
        {
          relation: "creditedWorks",
          of: [command.artistId],
        },
        {
          relation: "ownerImages",
          of: [command.artistId],
          followedBy: ["imageVariants"],
        },
      );
      break;
    case "artist.merge":
      keys.push(
        {
          entityType: "artist",
          entityId: command.sourceArtistId,
        },
        {
          entityType: "artist",
          entityId: command.targetArtistId,
        },
      );
      related.push(
        {
          relation: "creditedWorks",
          of: [command.sourceArtistId],
        },
        {
          relation: "ownerImages",
          of: [command.sourceArtistId, command.targetArtistId],
        },
      );
      break;
    case "image.update":
      keys.push({
        entityType: "image",
        entityId: command.imageId,
      });
      if (command.patch.role !== undefined) {
        related.push({
          relation: "sameOwnerImages",
          of: [command.imageId],
        });
      }
      break;
    case "image.move":
      keys.push(
        {
          entityType: "image",
          entityId: command.imageId,
        },
        {
          entityType: command.owner.type,
          entityId: command.owner.id,
        },
      );
      related.push({
        relation: "ownerImages",
        of: [command.owner.id],
      });
      break;
    case "image.delete":
      keys.push({
        entityType: "image",
        entityId: command.imageId,
      });
      related.push({
        relation: "imageVariants",
        of: [command.imageId],
      });
      break;
    case "image.role.replace":
      keys.push({
        entityType: command.owner.type,
        entityId: command.owner.id,
      });
      if (command.imageId) {
        keys.push({
          entityType: "image",
          entityId: command.imageId,
        });
      }
      related.push({
        relation: "ownerImages",
        of: [command.owner.id],
      });
      break;
    case "artwork.clear":
      keys.push({
        entityType: command.owner.type,
        entityId: command.owner.id,
      });
      related.push({
        relation: "ownerImages",
        of: [command.owner.id],
      });
      break;
    case "attachment.update":
    case "attachment.delete":
      keys.push({
        entityType: "attachment",
        entityId: command.attachmentId,
      });
      break;
    case "attachment.move":
      keys.push(
        {
          entityType: "attachment",
          entityId: command.attachmentId,
        },
        {
          entityType: "album",
          entityId: command.albumId,
        },
      );
      related.push({
        relation: "albumAttachments",
        of: [command.albumId],
      });
      break;
    case "tag.create":
    case "tag.update":
      keys.push({
        entityType: "tag",
        entityId: command.tagId,
      });
      // A name is taken however it is written, which only a look at each of them tells.
      scanTypes.push("tag");
      break;
    case "tag.delete":
      keys.push({
        entityType: "tag",
        entityId: command.tagId,
      });
      related.push({
        relation: "taggedWorks",
        of: [command.tagId],
      });
      break;
  }
  return {
    keys,
    related,
    scanTypes,
  };
}
