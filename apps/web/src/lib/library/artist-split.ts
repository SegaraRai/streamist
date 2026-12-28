import { artistNameKey, type CreditRole } from "@streamist/core/library";
import type { ArtistSplitPart, ArtistSplitRequest } from "@streamist/core/management";

import { creditPayload, type CreditDraft } from "./credits.ts";

/** An artist found in a name, with how it is credited there. */
export interface SuggestedPart {
  name: string;
  role: CreditRole;
  roleLabel?: string;
  creditedAs?: string;
  leadingJoin?: string;
}

const FEATURING =
  /(?:\s+|\s*(?<open>[(（])\s*)(?:(?:feat|ft|ｆｅａｔ|ｆｔ)[.．]|(?:feat|ft|featuring|ｆｅａｔ|ｆｔ|ｆｅａｔｕｒｉｎｇ)(?=\s))\s*/iu;
/** A name with its singers in parentheses, which "CV" may introduce. */
const BRACKETED =
  /^(?<name>.+?)\s*[(（]\s*(?<label>[CＣ][.．]?\s?[VＶ](?:\s*[.:：．・]\s*|\s+))?(?<voices>[^()（）]+?)\s*[)）]$/iu;
const UNBRACKETED =
  /^(?<name>.+?)\s+(?<label>[CＣ][.．]?\s?[VＶ]\s*[:：]\s*)(?<voices>[^()（）]+)$/iu;
const LIST_JOIN = /\s*[&＆、,，/／×]\s*|\s+・\s+/gu;
const DOT = /\s*・\s*/gu;

/** Whether the library already has an artist by this name. */
type IsKnown = (name: string) => boolean;

interface Listed {
  join: string;
  text: string;
}

/** Divides text at joins outside parentheses, keeping the join before each piece. */
function divide(text: string, joins: RegExp): Listed[] {
  const items: Listed[] = [];
  let start = 0;
  let join = "";
  for (const match of text.matchAll(joins)) {
    const before = text.slice(0, match.index);
    const depth = before.split(/[(（]/u).length - before.split(/[)）]/u).length;
    if (depth > 0) {
      continue;
    }
    items.push({ join, text: text.slice(start, match.index) });
    join = match[0];
    start = match.index + match[0].length;
  }
  items.push({ join, text: text.slice(start) });
  return items.filter((item) => item.text);
}

/**
 * Splits a list of names. "・" also occurs within one name, so without spaces it only divides when
 * `dots` says that the text lists people, or when a piece is a known artist.
 */
function listed(text: string, isKnown: IsKnown, dots = false): Listed[] {
  const pieces = divide(text, LIST_JOIN).flatMap((item) => {
    const names = singersIn(item.text)?.label ? [] : divide(item.text, DOT);
    return names.length > 1 && (dots || names.some((piece) => isKnown(piece.text)))
      ? names.map((piece, index) => (index === 0 ? { ...piece, join: item.join } : piece))
      : [item];
  });

  // A known artist whose name contains joins, such as "Fire/works", stays whole, unless a piece is
  // known too: then it is a combined artist that has not been split yet.
  const items: Listed[] = [];
  for (let index = 0; index < pieces.length;) {
    const { join, text: first } = pieces[index]!;
    let whole = first;
    let length = 1;
    let joined = first;
    for (let end = index + 1; end < pieces.length && !isKnown(pieces[end - 1]!.text); end++) {
      joined += pieces[end]!.join + pieces[end]!.text;
      if (!isKnown(pieces[end]!.text) && isKnown(joined)) {
        whole = joined;
        length = end - index + 1;
      }
    }
    items.push({
      join,
      text: whole,
    });
    index += length;
  }
  return items;
}

function singersIn(text: string) {
  const groups = (BRACKETED.exec(text) ?? UNBRACKETED.exec(text))?.groups;
  return (
    groups && {
      name: groups.name!,
      label: groups.label,
      voices: groups.voices!,
    }
  );
}

/**
 * Suggests how to split a name that lists artists ("A / B feat. C") or names singers
 * ("Character (CV. Actor)", "Group (A, B)"), or returns null when it holds only one. It also
 * divides a single act such as "Simon & Garfunkel", and takes an affiliation in parentheses for a
 * singer, since the split was asked for and is reviewed before it applies.
 */
export function suggestSplit(name: string, isKnown: IsKnown = () => false): SuggestedPart[] | null {
  const sourceKey = artistNameKey(name);
  // The artist being split is no evidence that its name is a single one.
  const known: IsKnown = (text) => artistNameKey(text) !== sourceKey && isKnown(text);
  const featuring = FEATURING.exec(name);
  const head = featuring ? name.slice(0, featuring.index) : name;
  const guests = featuring
    ? name
        .slice(featuring.index + featuring[0].length)
        .replace(featuring.groups?.open ? /\s*[)）]$/u : /$^/u, "")
    : "";
  const heads = listed(head, known);

  const singers: SuggestedPart[] = [];
  const part = (text: string, role: CreditRole, leadingJoin: string): SuggestedPart => {
    const found = singersIn(text);
    const voices = found ? listed(found.voices, known, true) : [];
    // Without "CV", a known artist such as "A (Group)" stays whole unless one of its names is known.
    const divided =
      found &&
      (found.label ||
        !known(text) ||
        [found.name, ...voices.map((voice) => voice.text)].some(known))
        ? found
        : undefined;
    if (divided) {
      singers.push(
        ...voices.map((voice) => ({
          name: voice.text,
          role: "vocalist" as const,
          ...(divided.label && { roleLabel: "CV" }),
        })),
      );
    }
    return {
      name: divided?.name ?? text,
      role,
      ...(divided && { creditedAs: text }),
      ...(leadingJoin && { leadingJoin }),
    };
  };
  const line = [
    ...heads.map(({ join, text }) => part(text, "primary", join)),
    // A join cannot hold the closing parenthesis of "A (feat. B)", so that form loses both.
    ...listed(guests, known, true).map(({ join, text }, index) =>
      part(
        text,
        "featured",
        index > 0 ? join : featuring!.groups?.open ? " feat. " : featuring![0],
      ),
    ),
  ];
  // An artist can hold only one of the credits.
  const taken = new Set<string>();
  const parts = [...line, ...singers].filter((item) => {
    const key = artistNameKey(item.name);
    return !taken.has(key) && taken.add(key);
  });
  return heads.length > 0 && parts.length > 1 ? parts : null;
}

/**
 * Finds the artist by a name, or else by an alias. Among several of the same name, the one with
 * the most credits is the likeliest.
 */
export function artistNamed<
  T extends { id: string; title: string; aliases?: readonly string[] | undefined },
>(name: string, artists: readonly T[], creditCounts: ReadonlyMap<string, number>): T | undefined {
  const nameKey = artistNameKey(name);
  const most = (matches: T[]) =>
    matches.toSorted((a, b) => (creditCounts.get(b.id) ?? 0) - (creditCounts.get(a.id) ?? 0))[0];
  return (
    most(artists.filter(({ title }) => artistNameKey(title) === nameKey)) ??
    most(
      artists.filter(({ aliases }) => aliases?.some((alias) => artistNameKey(alias) === nameKey)),
    )
  );
}

/**
 * Builds a split request from edited credits. The first primary artist takes the place of the
 * split credit, whose role the other primary artists share. Returns null while it is incomplete.
 */
export function splitRequest(
  sourceArtistId: string,
  creditedAs: readonly (string | null)[],
  drafts: readonly CreditDraft[],
  created: Readonly<Record<string, string>>,
  artistNames: ReadonlyMap<string, string>,
): ArtistSplitRequest | null {
  const first = drafts.find(({ role }) => role === "primary");
  if (
    !first ||
    drafts.length < 2 ||
    creditedAs.length === 0 ||
    drafts.some(({ artistId }) => !artistId || artistId === sourceArtistId) ||
    new Set(drafts.map(({ artistId }) => artistId)).size < drafts.length
  ) {
    return null;
  }
  const ordered = [first, ...drafts.filter((draft) => draft !== first)];
  const parts = creditPayload(ordered, artistNames).map(
    ({ artistId, role, leadingJoin, ...credit }, index) => ({
      artistId,
      ...(created[artistId] !== undefined && { createName: created[artistId] }),
      ...credit,
      ...(index > 0 && role !== "primary" && { role }),
      ...(index > 0 && leadingJoin && { leadingJoin }),
    }),
  );
  return {
    sourceArtistId: sourceArtistId as ArtistSplitRequest["sourceArtistId"],
    creditedAs: [...creditedAs],
    parts: parts as ArtistSplitPart[],
  };
}
