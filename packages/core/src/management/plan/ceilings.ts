import type { Entity } from "../../library/entities.ts";
import { entityKey } from "../../library/entity-key.ts";
import { LIMITS, LIMIT_EXCEEDED, imageLimit } from "../../limits.ts";
import { LibraryCommandPlanError } from "./draft.ts";

/**
 * Refuses a change that grows a library past one of its ceilings. A count or number that was
 * already past the ceiling, as a library from before it may be, can still shrink or stay. That is
 * why the schemas, which also read what is stored, leave these ceilings out.
 */
export function assertWithinLimits(before: Iterable<Entity>, after: Iterable<Entity>): void {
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
