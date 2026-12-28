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
 * Structured credit role classification. Use `roleLabel` for free-form descriptions
 * (e.g., "Strings arrangement", "Vocals") instead of adding custom enum values.
 */
export const CREDIT_ROLES = [
  "primary",
  "featured",
  "vocalist",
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
const ARTIST_LINE_ROLES: ReadonlySet<CreditRole> = new Set(["primary", "featured"]);

/**
 * Roles whose artists perform on the recording. A `vocalist` sings without being named in the
 * artist line, such as the voice actor of a character credited as primary.
 */
export const PERFORMING_CREDIT_ROLES: ReadonlySet<CreditRole> = new Set([
  ...ARTIST_LINE_ROLES,
  "vocalist",
]);

const CreditRoleSchema = z.enum(CREDIT_ROLES);

export type CreditRole = z.infer<typeof CreditRoleSchema>;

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

export type ArtistCredit = z.infer<typeof ArtistCreditSchema>;

const hasPrimaryArtist = (credits: readonly { role: string }[]) =>
  credits.some((credit) => credit.role === "primary");

/** Credit array schema for albums and tracks; requires at least one primary artist. */
export const PrimaryArtistCreditsSchema = ArtistCreditsSchema.refine(
  hasPrimaryArtist,
  "A primary artist is required",
);

const { creditedAs, leadingJoin, roleLabel } = ArtistCreditSchema.shape;

/** Request input schema for one artist credit with text normalization applied. */
export const ArtistCreditInputSchema = ArtistCreditSchema.extend({
  creditedAs: lineInput().nullable().describe(creditedAs.description!).default(null),
  leadingJoin: joinInput(LEADING_JOIN_MAX_LENGTH)
    .nullable()
    .describe(leadingJoin.description!)
    .default(null),
  roleLabel: lineInput(ROLE_LABEL_MAX_LENGTH)
    .nullable()
    .describe(roleLabel.description!)
    .default(null),
});

/** Request input schema for artist credits with text normalization applied. */
export const ArtistCreditsInputSchema = z
  .array(ArtistCreditInputSchema)
  .max(LIMITS.credits)
  .refine(hasPrimaryArtist, "A primary artist is required");

/** Returns the first primary artist ID from `credits`, falling back to the first credit or null. */
export function primaryArtistId(
  credits: readonly {
    artistId: string;
    role: string;
  }[],
): string | null {
  return (credits.find((credit) => credit.role === "primary") ?? credits[0])?.artistId ?? null;
}

/** Returns true for credits named in the artist line. */
export function isArtistLineCredit(credit: Pick<ArtistCredit, "role">): boolean {
  return ARTIST_LINE_ROLES.has(credit.role);
}

/** Returns true for credits whose track belongs to the artist's own tracks and playback. */
export function isPerformingCredit(credit: Pick<ArtistCredit, "role">): boolean {
  return PERFORMING_CREDIT_ROLES.has(credit.role);
}

/** Maps each track ID to the set of all artist IDs credited in any role on the track or its album. */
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

/** Default join string before an artist line credit when `leadingJoin` is null (`" feat. "` before the first featured artist, `", "` otherwise). */
export function defaultLeadingJoin(
  credit: Pick<ArtistCredit, "role">,
  previous: Pick<ArtistCredit, "role">,
): string {
  return credit.role === "featured" && previous.role !== "featured" ? " feat. " : ", ";
}

/** Single credit segment for an artist display line, with its leading join string (`""` for the first). */
interface ArtistLinePart<T> {
  credit: T;
  join: string;
  name: string;
}

/**
 * Returns ordered artist line credit segments with their leading join strings so UI components
 * can render each artist name as a separate link. The first segment's join is always empty.
 */
export function artistLineParts<
  T extends {
    artistName: string;
    creditedAs?: string | null | undefined;
    leadingJoin?: string | null | undefined;
    role: ArtistCredit["role"];
  },
>(credits: readonly T[]): ArtistLinePart<T>[] {
  return credits.filter(isArtistLineCredit).map((credit, index, line) => {
    const previous = line[index - 1];
    return {
      credit,
      join: previous ? (credit.leadingJoin ?? defaultLeadingJoin(credit, previous)) : "",
      name: credit.creditedAs ?? credit.artistName,
    };
  });
}

/** Formats the artist line credits into a display string such as `"A & B feat. C"`. */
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
