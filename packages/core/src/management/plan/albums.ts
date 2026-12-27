import { TagIdsSchema } from "../../library/entities.ts";
import { sameReleaseDate } from "../../library/release-date.ts";
import { LIMIT_EXCEEDED } from "../../limits.ts";
import {
  LibraryCommandPlanError,
  mergeDefined,
  unique,
  type CommandOf,
  type PlanDraft,
} from "./draft.ts";

export function planAlbumCommand(draft: PlanDraft, command: CommandOf<"album">): void {
  const {
    entities,
    userId,
    occurredAt,
    get,
    has,
    put,
    remove,
    requireTags,
    removeTracks,
    removeOwnedImages,
  } = draft;

  switch (command.type) {
    case "album.create": {
      if (has("album", command.albumId)) {
        throw new LibraryCommandPlanError("already_exists");
      }
      for (const c of command.credits) {
        get("artist", c.artistId);
      }
      put({
        ...command,
        entityType: "album",
        id: command.albumId,
        userId,
        description: "",
        revision: 0,
        createdAt: occurredAt,
      });
      break;
    }
    case "album.update": {
      const album = get("album", command.albumId);
      for (const credit of command.patch.credits ?? []) {
        get("artist", credit.artistId);
      }
      requireTags(command.patch.tagIds);
      put(mergeDefined(album, command.patch));
      break;
    }
    case "album.tags.moveToTracks": {
      const album = get("album", command.albumId);
      requireTags(command.tagIds);
      const moving = new Set(command.tagIds);
      const nextAlbumTags = (album.tagIds ?? []).filter((id) => !moving.has(id));
      put({
        ...album,
        tagIds: nextAlbumTags,
      });
      for (const entity of entities.values()) {
        if (entity.entityType !== "track" || entity.albumId !== album.id) {
          continue;
        }
        const currentTags = entity.tagIds ?? [];
        const nextTags = [...new Set([...currentTags, ...command.tagIds])];
        if (!TagIdsSchema.safeParse(nextTags).success) {
          throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
        }
        if (nextTags.length !== currentTags.length) {
          put({
            ...entity,
            tagIds: nextTags,
          });
        }
      }
      break;
    }
    case "album.delete": {
      const album = get("album", command.albumId);
      removeTracks(
        new Set(
          [...entities.values()].flatMap((entity) =>
            entity.entityType === "track" && entity.albumId === album.id ? [entity.id] : [],
          ),
        ),
      );
      removeOwnedImages({
        type: "album",
        id: album.id,
      });
      for (const entity of Array.from(entities.values())) {
        if (entity.entityType === "attachment" && entity.albumId === album.id) {
          remove(entity);
        }
      }
      remove(album);
      break;
    }
    case "album.merge": {
      const source = get("album", command.sourceAlbumId);
      const target = get("album", command.targetAlbumId);
      const occupiedRoles = new Set(
        [...entities.values()].flatMap((entity) =>
          entity.entityType === "image" &&
          entity.owner.type === "album" &&
          entity.owner.id === target.id &&
          entity.role !== null
            ? [entity.role]
            : [],
        ),
      );
      // The merged album keeps its own date, or takes the source's. A moved track that relied
      // on a different source date now holds that date itself.
      const releaseDate = target.releaseDate ?? source.releaseDate;
      const keptReleaseDate = sameReleaseDate(source.releaseDate, releaseDate)
        ? null
        : source.releaseDate;
      for (const entity of Array.from(entities.values())) {
        if (entity.entityType === "track" && entity.albumId === source.id) {
          put({
            ...entity,
            albumId: command.targetAlbumId,
            releaseDate: entity.releaseDate ?? keptReleaseDate,
          });
        } else if (
          entity.entityType === "image" &&
          entity.owner.type === "album" &&
          entity.owner.id === source.id
        ) {
          const role = entity.role !== null && occupiedRoles.has(entity.role) ? null : entity.role;
          if (role !== null) {
            occupiedRoles.add(role);
          }
          put({
            ...entity,
            owner: {
              type: "album",
              id: target.id,
            },
            role,
          });
        } else if (entity.entityType === "attachment" && entity.albumId === source.id) {
          put({
            ...entity,
            albumId: target.id,
          });
        }
      }
      const targetDiscs = new Set(target.discs.map(({ discNumber }) => discNumber));
      put({
        ...target,
        tagIds: unique([...target.tagIds, ...source.tagIds]),
        releaseDate,
        description: target.description || source.description,
        discs: [
          ...target.discs,
          ...source.discs.filter(({ discNumber }) => !targetDiscs.has(discNumber)),
        ].toSorted((left, right) => left.discNumber - right.discNumber),
      });
      remove(source);
      break;
    }
  }
}
