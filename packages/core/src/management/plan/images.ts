import { LibraryCommandPlanError, mergeDefined, type CommandOf, type PlanDraft } from "./draft.ts";

export function planImageCommand(draft: PlanDraft, command: CommandOf<"image" | "artwork">): void {
  const { entities, get, put, remove } = draft;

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
  }
}
