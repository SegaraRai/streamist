import type { Entity } from "../../library/entities.ts";
import type { LibraryCommand } from "../management.ts";

interface LibraryCommandReadScope {
  keys: {
    entityType: Entity["entityType"];
    entityId: string;
  }[];
  scanTypes: Entity["entityType"][];
}

export function libraryCommandReadScope(command: LibraryCommand): LibraryCommandReadScope {
  const keys: LibraryCommandReadScope["keys"] = [];
  const scanTypes = new Set<Entity["entityType"]>();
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
      scanTypes.add("image");
      scanTypes.add("imageVariant");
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
      scanTypes.add("playlist");
      scanTypes.add("audioVariant");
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
      scanTypes.add("track");
      break;
    case "album.delete":
      keys.push({
        entityType: "album",
        entityId: command.albumId,
      });
      scanTypes.add("track");
      scanTypes.add("playlist");
      scanTypes.add("image");
      scanTypes.add("attachment");
      scanTypes.add("audioVariant");
      scanTypes.add("imageVariant");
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
      scanTypes.add("track");
      scanTypes.add("image");
      scanTypes.add("attachment");
      break;
    case "artist.update":
      keys.push({
        entityType: "artist",
        entityId: command.artistId,
      });
      break;
    case "artist.delete":
    case "artist.merge":
      keys.push({
        entityType: "artist",
        entityId: command.type === "artist.delete" ? command.artistId : command.sourceArtistId,
      });
      if (command.type === "artist.merge") {
        keys.push({
          entityType: "artist",
          entityId: command.targetArtistId,
        });
      }
      scanTypes.add("album");
      scanTypes.add("track");
      scanTypes.add("image");
      if (command.type === "artist.delete") {
        scanTypes.add("imageVariant");
      }
      break;
    case "image.update":
      keys.push({
        entityType: "image",
        entityId: command.imageId,
      });
      if (command.patch.role !== undefined) {
        scanTypes.add("image");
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
      scanTypes.add("image");
      break;
    case "image.delete":
      keys.push({
        entityType: "image",
        entityId: command.imageId,
      });
      scanTypes.add("imageVariant");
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
      scanTypes.add("image");
      break;
    case "artwork.clear":
      keys.push({
        entityType: command.owner.type,
        entityId: command.owner.id,
      });
      scanTypes.add("image");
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
      scanTypes.add("attachment");
      break;
    case "tag.create":
    case "tag.update":
      keys.push({
        entityType: "tag",
        entityId: command.tagId,
      });
      scanTypes.add("tag");
      break;
    case "tag.delete":
      keys.push({
        entityType: "tag",
        entityId: command.tagId,
      });
      scanTypes.add("album");
      scanTypes.add("track");
      break;
  }
  return {
    keys,
    scanTypes: [...scanTypes],
  };
}
