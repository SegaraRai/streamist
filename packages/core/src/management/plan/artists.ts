import {
  LibraryCommandPlanError,
  mergeDefined,
  unique,
  type CommandOf,
  type PlanDraft,
} from "./draft.ts";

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

export function planArtistCommand(draft: PlanDraft, command: CommandOf<"artist">): void {
  const { entities, userId, occurredAt, get, has, put, remove, removeOwnedImages } = draft;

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
  }
}
