import { EntitySchema, TagIdsSchema, tagNameKey, type Entity } from "../library/entities.ts";
import { entityKey } from "../library/entity-key.ts";
import { sameReleaseDate } from "../library/release-date.ts";
import { LIMITS, LIMIT_EXCEEDED, imageLimit } from "../limits.ts";
import { reorder } from "../ordering.ts";
import { createUuidV7, type TagId, type TrackId, type UserId } from "../primitives.ts";
import type { LibraryCommand } from "./management.ts";

type TypedEntity<T extends Entity["entityType"]> = Extract<Entity, { entityType: T }>;

export interface PlannedEntityPut {
  type: "put";
  entity: Entity;
}

export interface PlannedEntityDelete {
  type: "delete";
  entityType: Entity["entityType"];
  entityId: string;
  objectKey: string | null;
}

export interface PlannedEntityReorder {
  type: "reorder";
  entityType: "playlist";
  entityId: string;
  field: "entries";
  itemId: string;
  beforeId?: string;
  afterId?: string;
}

export type PlannedEntityWrite = PlannedEntityPut | PlannedEntityDelete | PlannedEntityReorder;

export interface LibraryCommandPlan {
  writes: PlannedEntityWrite[];
}

export interface LibraryCommandReadScope {
  keys: {
    entityType: Entity["entityType"];
    entityId: string;
  }[];
  scanTypes: Entity["entityType"][];
}

export class LibraryCommandPlanError extends Error {
  override readonly name: string;
  readonly code: string;

  constructor(code: string) {
    super(code);

    this.code = code;
    this.name = "LibraryCommandPlanError";
  }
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

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function mergeDefined<T extends object>(value: T, patch: object): T {
  return {
    ...value,
    ...Object.fromEntries(Object.entries(patch).filter(([, item]) => item !== undefined)),
  };
}

function replaceCreditArtist<
  T extends {
    artistId: string;
    role: string;
    roleLabel?: string | null | undefined;
    creditedAs?: string | null | undefined;
    leadingJoin?: string | null | undefined;
  },
>(
  credits: readonly T[],
  sourceId: string,
  targetId: string,
  preservedCreditedAs: string | null,
): T[] {
  const seen = new Set<string>();
  return credits
    .map((credit) =>
      credit.artistId === sourceId
        ? {
            ...credit,
            artistId: targetId,
            ...(credit.creditedAs == null && preservedCreditedAs !== null
              ? { creditedAs: preservedCreditedAs }
              : {}),
          }
        : { ...credit },
    )
    .filter((credit) => {
      const creditKey = JSON.stringify([
        credit.artistId,
        credit.role,
        credit.roleLabel,
        credit.creditedAs,
      ]);
      if (seen.has(creditKey)) {
        return false;
      }
      seen.add(creditKey);
      return true;
    });
}

export function planLibraryCommand(
  sourceEntities: readonly Entity[],
  command: LibraryCommand,
  userId: UserId,
  occurredAt: string,
  /** Makes the IDs of new playlist entries. */
  createId: () => string = createUuidV7,
): LibraryCommandPlan {
  const entities = new Map(
    sourceEntities.map((entity) => [entityKey(entity.entityType, entity.id), entity]),
  );
  for (const entity of entities.values()) {
    if (
      (entity.entityType === "user" && entity.id !== userId) ||
      (entity.entityType !== "user" && entity.userId !== userId)
    ) {
      throw new LibraryCommandPlanError("owner_mismatch");
    }
  }
  const writes = new Map<string, PlannedEntityWrite>();

  const get = <T extends Entity["entityType"]>(type: T, id: string): TypedEntity<T> => {
    const entity = entities.get(entityKey(type, id));
    if (!entity || entity.entityType !== type) {
      throw new LibraryCommandPlanError(`${type}_not_found`);
    }
    if (entity.entityType !== "user" && entity.userId !== userId) {
      throw new LibraryCommandPlanError("owner_mismatch");
    }
    return entity as TypedEntity<T>;
  };

  const has = (type: Entity["entityType"], id: string): boolean =>
    entities.has(entityKey(type, id));

  const put = (entity: object): void => {
    const parsed = EntitySchema.safeParse({ ...entity, updatedAt: occurredAt });
    if (!parsed.success) {
      throw new LibraryCommandPlanError("invalid_entity");
    }
    entities.set(entityKey(parsed.data.entityType, parsed.data.id), parsed.data);
    writes.set(entityKey(parsed.data.entityType, parsed.data.id), {
      type: "put",
      entity: parsed.data,
    });
  };

  const remove = (entity: Entity): void => {
    entities.delete(entityKey(entity.entityType, entity.id));
    writes.set(entityKey(entity.entityType, entity.id), {
      type: "delete",
      entityType: entity.entityType,
      entityId: entity.id,
      objectKey:
        entity.entityType === "audioVariant" || entity.entityType === "imageVariant"
          ? entity.objectKey
          : null,
    });
  };

  const removeTracks = (trackIds: ReadonlySet<string>): void => {
    for (const entity of Array.from(entities.values())) {
      if (
        entity.entityType === "playlist" &&
        entity.entries.some(({ trackId }) => trackIds.has(trackId))
      ) {
        put({
          ...entity,
          entries: entity.entries.filter(({ trackId }) => !trackIds.has(trackId)),
        });
      }
      if (
        (entity.entityType === "audioVariant" && trackIds.has(entity.trackId)) ||
        (entity.entityType === "track" && trackIds.has(entity.id))
      ) {
        remove(entity);
      }
    }
  };

  const newEntries = (trackIds: readonly TrackId[]) => {
    for (const trackId of unique(trackIds)) {
      get("track", trackId);
    }
    return trackIds.map((trackId) => ({ id: createId(), trackId }));
  };

  const requireTags = (tagIds: readonly TagId[] | undefined): void => {
    for (const tagId of tagIds ?? []) {
      get("tag", tagId);
    }
  };

  const assertTagNameAvailable = (tagId: string, name: string): void => {
    const nameKey = tagNameKey(name);
    if (
      [...entities.values()].some(
        (entity) =>
          entity.entityType === "tag" && entity.id !== tagId && tagNameKey(entity.name) === nameKey,
      )
    ) {
      throw new LibraryCommandPlanError("tag_name_conflict");
    }
  };

  const removeOwnedImages = (owner: {
    type: "album" | "artist" | "playlist";
    id: string;
  }): void => {
    const imageIds = new Set(
      [...entities.values()]
        .filter(
          (entity) =>
            entity.entityType === "image" &&
            entity.owner.type === owner.type &&
            entity.owner.id === owner.id,
        )
        .map((entity) => entity.id),
    );
    for (const entity of Array.from(entities.values())) {
      if (entity.entityType === "imageVariant" && imageIds.has(entity.imageId)) {
        remove(entity);
      }
      if (entity.entityType === "image" && imageIds.has(entity.id)) {
        remove(entity);
      }
    }
  };

  const assertImageRoleAvailable = (
    imageId: string,
    owner: { type: "album" | "artist" | "playlist"; id: string },
    role: "artwork" | "heroBackground" | null,
  ): void => {
    if (role === null) {
      return;
    }
    if (role === "heroBackground" && owner.type !== "artist") {
      throw new LibraryCommandPlanError("invalid_image_role");
    }
    if (
      [...entities.values()].some(
        (entity) =>
          entity.entityType === "image" &&
          entity.id !== imageId &&
          entity.owner.type === owner.type &&
          entity.owner.id === owner.id &&
          entity.role === role,
      )
    ) {
      throw new LibraryCommandPlanError("image_role_conflict");
    }
  };

  switch (command.type) {
    case "artist.create": {
      if (has("artist", command.artistId)) {
        throw new LibraryCommandPlanError("already_exists");
      }
      put({
        entityType: "artist",
        id: command.artistId,
        userId,
        name: command.name,
        aliases: command.aliases,
        description: command.description ?? "",
        revision: 0,
        createdAt: occurredAt,
      });
      break;
    }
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
    case "playlist.create": {
      if (has("playlist", command.playlistId)) {
        throw new LibraryCommandPlanError("already_exists");
      }
      put({
        entityType: "playlist",
        id: command.playlistId,
        userId,
        title: command.title,
        description: command.description ?? "",
        entries: newEntries(command.trackIds),
        revision: 0,
        createdAt: occurredAt,
        updatedAt: occurredAt,
      });
      break;
    }
    case "playlist.update": {
      const playlist = get("playlist", command.playlistId);
      put(mergeDefined(playlist, command.patch));
      break;
    }
    case "playlist.delete": {
      const playlist = get("playlist", command.playlistId);
      removeOwnedImages({ type: "playlist", id: playlist.id });
      remove(playlist);
      break;
    }
    case "playlist.tracks.add": {
      const playlist = get("playlist", command.playlistId);
      if (playlist.entries.length + command.trackIds.length > LIMITS.playlistTracks) {
        throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
      }
      put({
        ...playlist,
        entries: [...playlist.entries, ...newEntries(command.trackIds)],
      });
      break;
    }
    case "playlist.entries.remove": {
      const playlist = get("playlist", command.playlistId);
      const removed = new Set<string>(command.entryIds);
      put({
        ...playlist,
        entries: playlist.entries.filter(({ id }) => !removed.has(id)),
      });
      break;
    }
    case "playlist.entries.reorder": {
      const playlist = get("playlist", command.playlistId);
      const entryIds: string[] = playlist.entries.map(({ id }) => id);
      if (!entryIds.includes(command.entryId)) {
        throw new LibraryCommandPlanError("entry_not_in_playlist");
      }
      if (command.beforeId && command.afterId) {
        throw new LibraryCommandPlanError("ambiguous_anchor");
      }
      const anchor = command.beforeId ?? command.afterId;
      if (anchor && anchor !== command.entryId && !entryIds.includes(anchor)) {
        throw new LibraryCommandPlanError("anchor_not_found");
      }
      reorder(entryIds, {
        itemId: command.entryId,
        ...(command.beforeId ? { beforeId: command.beforeId } : {}),
        ...(command.afterId ? { afterId: command.afterId } : {}),
      });
      writes.set(entityKey("playlist", playlist.id), {
        type: "reorder",
        entityType: "playlist",
        entityId: playlist.id,
        field: "entries",
        itemId: command.entryId,
        ...(command.beforeId ? { beforeId: command.beforeId } : {}),
        ...(command.afterId ? { afterId: command.afterId } : {}),
      });
      break;
    }
    case "track.update": {
      const track = get("track", command.trackId);
      if (command.patch.albumId) {
        get("album", command.patch.albumId);
      }
      for (const credit of command.patch.credits ?? []) {
        get("artist", credit.artistId);
      }
      requireTags(command.patch.tagIds);
      put(mergeDefined(track, command.patch));
      break;
    }
    case "track.batchUpdate": {
      for (const credit of command.patch.credits ?? []) {
        get("artist", credit.artistId);
      }
      requireTags(command.patch.addTagIds);
      const removed = new Set(command.patch.removeTagIds ?? []);
      const added = command.patch.addTagIds ?? [];
      for (const trackId of new Set(command.trackIds)) {
        const track = get("track", trackId);
        const currentTags = track.tagIds ?? [];
        const nextTags =
          added.length > 0 || removed.size > 0
            ? [...new Set([...currentTags.filter((id) => !removed.has(id)), ...added])]
            : currentTags;
        if (!TagIdsSchema.safeParse(nextTags).success) {
          throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
        }
        put(
          mergeDefined(track, {
            ...(added.length > 0 || removed.size > 0 ? { tagIds: nextTags } : {}),
            ...(command.patch.genre !== undefined ? { genre: command.patch.genre } : {}),
            ...(command.patch.releaseDate !== undefined
              ? { releaseDate: command.patch.releaseDate }
              : {}),
            ...(command.patch.credits !== undefined ? { credits: command.patch.credits } : {}),
          }),
        );
      }
      break;
    }
    case "track.delete": {
      removeTracks(new Set([get("track", command.trackId).id]));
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
    case "artist.update": {
      const artist = get("artist", command.artistId);
      put(mergeDefined(artist, command.patch));
      break;
    }
    case "artist.delete": {
      const artist = get("artist", command.artistId);
      const referenced = [...entities.values()].some(
        (entity) =>
          (entity.entityType === "album" || entity.entityType === "track") &&
          entity.credits.some((credit) => credit.artistId === artist.id),
      );
      if (referenced) {
        throw new LibraryCommandPlanError("artist_referenced");
      }
      removeOwnedImages({ type: "artist", id: artist.id });
      remove(artist);
      break;
    }
    case "artist.merge": {
      const source = get("artist", command.sourceArtistId);
      const target = get("artist", command.targetArtistId);
      const preservedCreditedAs =
        (command.preserveCreditedAs ?? true) && source.name !== target.name ? source.name : null;
      put({
        ...target,
        aliases: unique([...target.aliases, source.name, ...source.aliases]).filter(
          (name) => name !== target.name,
        ),
      });
      const occupiedRoles = new Set(
        [...entities.values()].flatMap((entity) =>
          entity.entityType === "image" &&
          entity.owner.type === "artist" &&
          entity.owner.id === target.id &&
          entity.role !== null
            ? [entity.role]
            : [],
        ),
      );
      for (const entity of Array.from(entities.values())) {
        if (
          (entity.entityType === "album" || entity.entityType === "track") &&
          entity.credits.some((credit) => credit.artistId === source.id)
        ) {
          put({
            ...entity,
            credits: replaceCreditArtist(
              entity.credits,
              source.id,
              command.targetArtistId,
              preservedCreditedAs,
            ),
          });
        } else if (
          entity.entityType === "image" &&
          entity.owner.type === "artist" &&
          entity.owner.id === source.id
        ) {
          const role = entity.role !== null && occupiedRoles.has(entity.role) ? null : entity.role;
          if (role !== null) {
            occupiedRoles.add(role);
          }
          put({
            ...entity,
            owner: {
              type: "artist",
              id: target.id,
            },
            role,
          });
        }
      }
      remove(source);
      break;
    }
    case "image.update": {
      const image = get("image", command.imageId);
      const role = command.patch.role === undefined ? image.role : command.patch.role;
      assertImageRoleAvailable(image.id, image.owner, role);
      put(mergeDefined(image, command.patch));
      break;
    }
    case "image.move": {
      const image = get("image", command.imageId);
      get(command.owner.type, command.owner.id);
      const role = command.role === undefined ? image.role : command.role;
      assertImageRoleAvailable(image.id, command.owner, role);
      put({
        ...image,
        owner: command.owner,
        role,
      });
      break;
    }
    case "image.delete": {
      const image = get("image", command.imageId);
      for (const entity of Array.from(entities.values())) {
        if (entity.entityType === "imageVariant" && entity.imageId === image.id) {
          remove(entity);
        }
      }
      remove(image);
      break;
    }
    case "image.role.replace": {
      get(command.owner.type, command.owner.id);
      const replacement = command.imageId ? get("image", command.imageId) : null;
      if (
        replacement &&
        (replacement.owner.type !== command.owner.type || replacement.owner.id !== command.owner.id)
      ) {
        throw new LibraryCommandPlanError("image_owner_mismatch");
      }
      if (command.role === "heroBackground" && command.owner.type !== "artist") {
        throw new LibraryCommandPlanError("invalid_image_role");
      }
      for (const entity of Array.from(entities.values())) {
        if (
          entity.entityType === "image" &&
          entity.owner.type === command.owner.type &&
          entity.owner.id === command.owner.id &&
          entity.role === command.role &&
          entity.id !== replacement?.id
        ) {
          put({
            ...entity,
            role: null,
          });
        }
      }
      if (replacement && replacement.role !== command.role) {
        put({
          ...replacement,
          role: command.role,
        });
      }
      break;
    }
    case "artwork.clear": {
      get(command.owner.type, command.owner.id);
      for (const entity of Array.from(entities.values())) {
        if (
          entity.entityType === "image" &&
          entity.owner.type === command.owner.type &&
          entity.owner.id === command.owner.id &&
          entity.role === "artwork"
        ) {
          put({
            ...entity,
            role: null,
          });
        }
      }
      break;
    }
    case "attachment.update": {
      put(mergeDefined(get("attachment", command.attachmentId), command.patch));
      break;
    }
    case "attachment.move": {
      const attachment = get("attachment", command.attachmentId);
      put({
        ...attachment,
        albumId: get("album", command.albumId).id,
      });
      break;
    }
    case "attachment.delete": {
      remove(get("attachment", command.attachmentId));
      break;
    }
    case "tag.create": {
      if (has("tag", command.tagId)) {
        throw new LibraryCommandPlanError("already_exists");
      }
      assertTagNameAvailable(command.tagId, command.name);
      put({
        entityType: "tag",
        id: command.tagId,
        userId,
        name: command.name,
        revision: 0,
        createdAt: occurredAt,
      });
      break;
    }
    case "tag.update": {
      const tag = get("tag", command.tagId);
      assertTagNameAvailable(tag.id, command.patch.name);
      put(mergeDefined(tag, command.patch));
      break;
    }
    case "tag.delete": {
      const tag = get("tag", command.tagId);
      for (const entity of Array.from(entities.values())) {
        if (
          (entity.entityType === "album" || entity.entityType === "track") &&
          entity.tagIds.includes(tag.id)
        ) {
          put({
            ...entity,
            tagIds: entity.tagIds.filter((id) => id !== tag.id),
          });
        }
      }
      remove(tag);
      break;
    }
  }

  assertWithinLimits(sourceEntities, entities.values());
  return {
    writes: [...writes.values()],
  };
}

/**
 * Refuses a change that grows a library past one of its ceilings. A count or number that was
 * already past the ceiling, as a library from before it may be, can still shrink or stay. That is
 * why the schemas, which also read what is stored, leave these ceilings out.
 */
function assertWithinLimits(before: Iterable<Entity>, after: Iterable<Entity>): void {
  const counts = (entities: Iterable<Entity>) => {
    let tags = 0;
    const images = new Map<string, number>();
    const attachments = new Map<string, number>();
    const entries = new Map<string, number>();
    const aliases = new Map<string, number>();
    const discs = new Map<string, number>();
    const tracks = new Map<string, number>();
    const tempos = new Map<string, number>();
    for (const entity of entities) {
      if (entity.entityType === "tag") {
        tags += 1;
      } else if (entity.entityType === "image") {
        const owner = entityKey(entity.owner.type, entity.owner.id);
        images.set(owner, (images.get(owner) ?? 0) + 1);
      } else if (entity.entityType === "attachment") {
        attachments.set(entity.albumId, (attachments.get(entity.albumId) ?? 0) + 1);
      } else if (entity.entityType === "playlist") {
        entries.set(entity.id, entity.entries.length);
      } else if (entity.entityType === "artist") {
        aliases.set(entity.id, entity.aliases.length);
      } else if (entity.entityType === "album") {
        // No two discs have one number, so this bounds how many there are as well.
        discs.set(entity.id, Math.max(0, ...entity.discs.map(({ discNumber }) => discNumber)));
      } else if (entity.entityType === "track") {
        discs.set(entity.id, entity.discNumber);
        tracks.set(entity.id, entity.trackNumber);
        tempos.set(entity.id, entity.bpm ?? 0);
      }
    }
    return {
      tags,
      images,
      attachments,
      entries,
      aliases,
      discs,
      tracks,
      tempos,
    };
  };
  const previous = counts(before);
  const next = counts(after);
  const grewPast = (count: number, was: number, limit: number) => count > limit && count > was;
  if (grewPast(next.tags, previous.tags, LIMITS.tags)) {
    throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
  }
  for (const [owner, count] of next.images) {
    const ownerType = owner.slice(0, owner.indexOf(":")) as Parameters<typeof imageLimit>[0];
    if (grewPast(count, previous.images.get(owner) ?? 0, imageLimit(ownerType))) {
      throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
    }
  }
  for (const [kind, limit] of [
    ["attachments", LIMITS.albumAttachments],
    ["entries", LIMITS.playlistTracks],
    ["aliases", LIMITS.artistAliases],
    ["discs", LIMITS.trackNumber],
    ["tracks", LIMITS.trackNumber],
    ["tempos", LIMITS.bpm],
  ] as const) {
    for (const [id, value] of next[kind]) {
      if (grewPast(value, previous[kind].get(id) ?? 0, limit)) {
        throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
      }
    }
  }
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
