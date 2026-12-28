import { isArtistLineCredit, type ArtistCredit, type CreditRole } from "../../library/credits.ts";
import { LIMITS, LIMIT_EXCEEDED } from "../../limits.ts";
import type { ArtistSplitPart } from "../management.ts";
import { replaceCredits } from "./credits.ts";
import { LibraryCommandPlanError, unique, type CommandOf, type PlanDraft } from "./draft.ts";

/** Returns the role that `part` gets in place of `credit`, or null if it is left out there. */
export function splitRole(
  credit: Pick<ArtistCredit, "role">,
  part: Pick<ArtistSplitPart, "role">,
): CreditRole | null {
  const inLine = isArtistLineCredit(credit);
  // A featured credit has no primary part, and a composer credit neither primary nor featured.
  const role =
    part.role === undefined || part.role === "primary" || (part.role === "featured" && !inLine)
      ? credit.role
      : part.role;
  // Whoever sings, for example, did not compose: such parts belong to the artist line only. An
  // "other" part, such as the group a composer belongs to, applies to every credit.
  return inLine || role === credit.role || role === "other" ? role : null;
}

/** Returns the credits that replace `credit` when its artist is split into `parts`. */
function splitCredit(credit: ArtistCredit, parts: readonly ArtistSplitPart[]): ArtistCredit[] {
  const inLine = isArtistLineCredit(credit);
  return parts.flatMap((part, index) => {
    const role = splitRole(credit, part);
    if (role === null) {
      return [];
    }
    const inherits = role === credit.role && (!inLine || part.roleLabel === undefined);
    return [
      {
        artistId: part.artistId,
        role,
        roleLabel: inherits ? credit.roleLabel : (part.roleLabel ?? null),
        creditedAs: part.creditedAs ?? null,
        leadingJoin: index === 0 ? credit.leadingJoin : inLine ? (part.leadingJoin ?? null) : null,
      },
    ];
  });
}

/**
 * Returns which names of the source artist pass to a part: when a part is credited by one of the
 * split names, that name still stands for the part, so an import must find it there.
 */
function movedNames(
  source: { name: string; aliases: readonly string[] },
  { creditedAs, parts }: CommandOf<"artist"> & { type: "artist.split" },
): { artistId: string; names: string[] } | null {
  const names = unique([
    ...(creditedAs.includes(null) ? [source.name] : []),
    ...source.aliases.filter((alias) => creditedAs.includes(alias)),
  ]);
  const heir = parts.find((part) => part.creditedAs != null && names.includes(part.creditedAs));
  return heir ? { artistId: heir.artistId, names } : null;
}

/**
 * Replaces credits of one artist, such as "A feat. B", by credits of several, in place. The source
 * artist is not deleted here: whoever applies the plan deletes artists that nothing uses any more.
 */
export function planArtistSplit(
  { entities, userId, occurredAt, get, has, put }: PlanDraft,
  command: CommandOf<"artist"> & { type: "artist.split" },
): void {
  const { parts } = command;
  const source = get("artist", command.sourceArtistId);
  const moved = movedNames(source, command);
  for (const { artistId, createName } of parts) {
    if (createName !== undefined && has("artist", artistId)) {
      throw new LibraryCommandPlanError("already_exists");
    }
    const artist =
      createName === undefined
        ? get("artist", artistId)
        : {
            entityType: "artist" as const,
            id: artistId,
            userId,
            name: createName,
            aliases: [],
            description: "",
            revision: 0,
            createdAt: occurredAt,
          };
    const aliases = unique([
      ...artist.aliases,
      ...(moved?.artistId === artistId ? moved.names : []),
    ]).filter((name) => name !== artist.name);
    if (createName !== undefined || aliases.length !== artist.aliases.length) {
      put({ ...artist, aliases });
    }
  }
  const kept = source.aliases.filter((alias) => !moved?.names.includes(alias));
  if (kept.length !== source.aliases.length) {
    put({ ...source, aliases: kept });
  }

  const unmatched = new Set(command.creditedAs);
  const isSplit = ({ artistId, creditedAs }: ArtistCredit) =>
    artistId === source.id && command.creditedAs.includes(creditedAs);
  let found = false;
  for (const entity of Array.from(entities.values())) {
    if (
      (entity.entityType !== "album" && entity.entityType !== "track") ||
      !entity.credits.some(isSplit)
    ) {
      continue;
    }
    found = true;
    const credits = replaceCredits(entity.credits, (credit) => {
      if (!isSplit(credit)) {
        return null;
      }
      unmatched.delete(credit.creditedAs);
      return splitCredit(credit, parts);
    });
    if (credits.length > LIMITS.credits) {
      throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
    }
    put({ ...entity, credits });
  }
  unmatched.delete(null);
  if (!found || unmatched.size > 0) {
    throw new LibraryCommandPlanError("credit_not_found");
  }
}
