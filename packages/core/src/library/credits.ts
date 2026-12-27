import { z } from "zod";

import { LIMITS } from "../limits.ts";
import { ArtistIdSchema, NonEmptyTextSchema } from "../primitives.ts";
import {
  LEADING_JOIN_MAX_LENGTH,
  ROLE_LABEL_MAX_LENGTH,
  joinInput,
  lineInput,
} from "../text/text.ts";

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
  creditedAs: NonEmptyTextSchema.nullable()
    .default(null)
    .describe(
      "The name this release credits the artist by, when it differs from the artist's own name; null shows the artist's name.",
    ),
  leadingJoin: z
    .string()
    .max(LEADING_JOIN_MAX_LENGTH)
    .nullable()
    .default(null)
    .describe(
      'Text shown before this credit when another precedes it, such as " & " or " feat. "; null picks one from the role.',
    ),
  role: CreditRoleSchema.default("primary"),
  roleLabel: z
    .string()
    .trim()
    .min(1)
    .max(ROLE_LABEL_MAX_LENGTH)
    .nullable()
    .default(null)
    .describe(
      'The role in the credit\'s own words, such as "Strings arrangement" or "Vocals"; role only classifies it.',
    ),
});

export const ArtistCreditsSchema = z.array(ArtistCreditSchema).max(LIMITS.credits);

const hasPrimaryArtist = (credits: readonly { role: string }[]) =>
  credits.some((credit) => credit.role === "primary");

/** Credits a new or edited album or track must have: at least one primary artist. */
export const PrimaryArtistCreditsSchema = ArtistCreditsSchema.refine(
  hasPrimaryArtist,
  "A primary artist is required",
);

const { creditedAs, leadingJoin, roleLabel } = ArtistCreditSchema.shape;

/** Credits as somebody sends them. */
export const ArtistCreditsInputSchema = z
  .array(
    ArtistCreditSchema.extend({
      creditedAs: lineInput().nullable().default(null).describe(creditedAs.description!),
      leadingJoin: joinInput(LEADING_JOIN_MAX_LENGTH)
        .nullable()
        .default(null)
        .describe(leadingJoin.description!),
      roleLabel: lineInput(ROLE_LABEL_MAX_LENGTH)
        .nullable()
        .default(null)
        .describe(roleLabel.description!),
    }),
  )
  .max(LIMITS.credits)
  .refine(hasPrimaryArtist, "A primary artist is required");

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

/** Every artist credited on each track, in any role, on the track itself or on its album. */
export function creditedArtistIds(library: {
  albums: readonly { id: string; credits: readonly { artistId: string }[] }[];
  tracks: readonly { id: string; albumId: string; credits: readonly { artistId: string }[] }[];
}): Map<string, ReadonlySet<string>> {
  const albums = new Map(library.albums.map(({ id, credits }) => [id, credits]));
  return new Map(
    library.tracks.map(({ id, albumId, credits }) => [
      id,
      new Set([...(albums.get(albumId) ?? []), ...credits].map(({ artistId }) => artistId)),
    ]),
  );
}

/** The join shown before a performer when its own is absent: " feat. " opens the featured artists. */
export function defaultLeadingJoin(
  credit: Pick<ArtistCredit, "role">,
  previous: Pick<ArtistCredit, "role">,
): string {
  return credit.role === "featured" && previous.role !== "featured" ? " feat. " : ", ";
}

/** One performer of an artist line, with the join shown before it ("" for the first). */
export interface ArtistLinePart<T> {
  credit: T;
  join: string;
  name: string;
}

/**
 * The performers of an artist line in order, each with the join before it, so that a page can
 * link each name on its own. The first credit's join is never shown.
 */
export function artistLineParts<
  T extends {
    artistName: string;
    creditedAs?: string | null | undefined;
    leadingJoin?: string | null | undefined;
    role: ArtistCredit["role"];
  },
>(credits: readonly T[]): ArtistLinePart<T>[] {
  return credits.filter(isPerformingCredit).map((credit, index, performers) => {
    const previous = performers[index - 1];
    return {
      credit,
      join: previous ? (credit.leadingJoin ?? defaultLeadingJoin(credit, previous)) : "",
      name: credit.creditedAs ?? credit.artistName,
    };
  });
}

/** The artist line of an album or track, from its performing credits in order: "A & B feat. C". */
export function formatArtistCredits(
  credits: readonly {
    artistName: string;
    creditedAs?: string | null | undefined;
    leadingJoin?: string | null | undefined;
    role: ArtistCredit["role"];
  }[],
): string {
  return artistLineParts(credits)
    .map(({ join, name }) => join + name)
    .join("");
}
