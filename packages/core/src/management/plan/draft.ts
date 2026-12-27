import { EntitySchema, type Entity } from "../../library/entities.ts";
import { entityKey } from "../../library/entity-key.ts";
import type { TagId, UserId } from "../../primitives.ts";
import type { LibraryCommand } from "../management.ts";

type TypedEntity<T extends Entity["entityType"]> = Extract<Entity, { entityType: T }>;

interface PlannedEntityPut {
  type: "put";
  entity: Entity;
}

interface PlannedEntityDelete {
  type: "delete";
  entityType: Entity["entityType"];
  entityId: string;
  objectKey: string | null;
}

interface PlannedEntityReorder {
  type: "reorder";
  entityType: "playlist";
  entityId: string;
  field: "entries";
  itemId: string;
  beforeId?: string;
  afterId?: string;
}

export type PlannedEntityWrite = PlannedEntityPut | PlannedEntityDelete | PlannedEntityReorder;

/** Extracts all `LibraryCommand` variants whose `type` starts with `${Subject}.`. */
export type CommandOf<Subject extends string> = Extract<
  LibraryCommand,
  { type: `${Subject}.${string}` }
>;

export class LibraryCommandPlanError extends Error {
  override readonly name: string;
  readonly code: string;

  constructor(code: string) {
    super(code);

    this.code = code;
    this.name = "LibraryCommandPlanError";
  }
}

export function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

export function mergeDefined<T extends object>(value: T, patch: object): T {
  return {
    ...value,
    ...Object.fromEntries(Object.entries(patch).filter(([, item]) => item !== undefined)),
  };
}

/** Creates a mutable planning workspace tracking current entity state and accumulated writes for a command. */
export function createPlanDraft(
  sourceEntities: readonly Entity[],
  userId: UserId,
  occurredAt: string,
  /** ID generator for newly created playlist entries. */
  createId: () => string,
) {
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
    const parsed = EntitySchema.safeParse({
      ...entity,
      updatedAt: occurredAt,
    });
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

  const requireTags = (tagIds: readonly TagId[] | undefined): void => {
    for (const tagId of tagIds ?? []) {
      get("tag", tagId);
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

  return {
    entities,
    writes,
    userId,
    occurredAt,
    createId,
    get,
    has,
    put,
    remove,
    requireTags,
    removeTracks,
    removeOwnedImages,
  };
}

export type PlanDraft = ReturnType<typeof createPlanDraft>;
