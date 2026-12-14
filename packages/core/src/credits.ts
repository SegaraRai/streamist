import { z } from "zod";

import { ArtistIdSchema, NonEmptyTextSchema } from "./primitives.ts";

/**
 * What a credited artist did. The role classifies; `roleLabel` says it in the user's words
 * ("Strings arrangement", "Vocals"), so free wording never needs a role of its own.
 */
export const CREDIT_ROLES = [
  "primary",
  "featured",
  "remixer",
  "composer",
  "lyricist",
  "arranger",
  "producer",
  "performer",
  "conductor",
  "other",
] as const;

/** Roles shown in an artist line such as "A & B feat. C". */
export const PERFORMING_CREDIT_ROLES = ["primary", "featured"] as const;

export const CreditRoleSchema = z.enum(CREDIT_ROLES);

export const ArtistCreditSchema = z.object({
  artistId: ArtistIdSchema,
  creditedAs: NonEmptyTextSchema.nullable().default(null),
  /** Text shown before this credit when another precedes it, such as " & " or " feat. ". */
  leadingJoin: z.string().max(64).nullable().default(null),
  role: CreditRoleSchema.default("primary"),
  roleLabel: z.string().trim().min(1).max(128).nullable().default(null),
});

export const ArtistCreditsSchema = z.array(ArtistCreditSchema).max(100);

/** Credits a new or edited album or track must have: at least one primary artist. */
export const PrimaryArtistCreditsSchema = ArtistCreditsSchema.refine(
  (credits) => credits.some((credit) => credit.role === "primary"),
  "A primary artist is required",
);

export type CreditRole = z.infer<typeof CreditRoleSchema>;
export type ArtistCredit = z.infer<typeof ArtistCreditSchema>;

/** The artist an album or track is filed under: its first primary credit. */
export function primaryArtistId(
  credits: readonly { artistId: string; role: string }[],
): string | null {
  return (credits.find((credit) => credit.role === "primary") ?? credits[0])?.artistId ?? null;
}

export function isPerformingCredit(credit: Pick<ArtistCredit, "role">): boolean {
  return (PERFORMING_CREDIT_ROLES as readonly string[]).includes(credit.role);
}

/** The join shown before a performer when its own is absent: " feat. " opens the featured artists. */
export function defaultLeadingJoin(
  credit: Pick<ArtistCredit, "role">,
  previous: Pick<ArtistCredit, "role">,
): string {
  return credit.role === "featured" && previous.role !== "featured" ? " feat. " : ", ";
}

/**
 * The artist line of an album or track, from its performing credits in order: "A & B feat. C".
 * The first credit's join is never shown.
 */
export function formatArtistCredits(
  credits: readonly {
    artistName: string;
    creditedAs?: string | null | undefined;
    leadingJoin?: string | null | undefined;
    role: ArtistCredit["role"];
  }[],
): string {
  return credits
    .filter(isPerformingCredit)
    .map((credit, index, performers) => {
      const previous = performers[index - 1];
      const join = previous ? (credit.leadingJoin ?? defaultLeadingJoin(credit, previous)) : "";
      return join + (credit.creditedAs ?? credit.artistName);
    })
    .join("");
}
