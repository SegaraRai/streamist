import { tagNameKey } from "../../library/entities.ts";
import { LibraryCommandPlanError, mergeDefined, type CommandOf, type PlanDraft } from "./draft.ts";

export function planTagCommand(draft: PlanDraft, command: CommandOf<"tag">): void {
  const { entities, userId, occurredAt, get, has, put, remove } = draft;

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

  switch (command.type) {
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
}
