import type { CreditRole } from "@streamist/core/library";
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

const FEATURING = /(?:\s+|\s*(?<open>[(（])\s*)(?:feat\.|ft\.|(?:feat|ft|featuring)(?=\s))\s*/iu;
const VOICED =
  /^(?<name>.+?)\s*[(（]\s*C\.?\s?V(?:[.:：．・]\s*|\s+)(?<voices>[^()（）]+?)\s*[)）]$/iu;
const LIST_JOIN = /\s*[&＆、,，]\s*/gu;

/** Splits a list of names at joins outside parentheses, keeping the join before each name. */
function listed(text: string): { join: string; text: string }[] {
  const items: { join: string; text: string }[] = [];
  let start = 0;
  let join = "";
  for (const match of text.matchAll(LIST_JOIN)) {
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
 * Suggests how to split a name that says who sings ("A feat. B & C", "Character (CV. Actor)").
 * Returns null for any other name, as "Simon & Garfunkel" or "Artist (Group)" cannot be told from
 * a list of artists by its punctuation.
 */
export function suggestSplit(name: string): SuggestedPart[] | null {
  const featuring = FEATURING.exec(name);
  const head = featuring ? name.slice(0, featuring.index) : name;
  const guests = featuring
    ? name
        .slice(featuring.index + featuring[0].length)
        .replace(featuring.groups?.open ? /\s*[)）]$/u : /$^/u, "")
    : "";
  const heads = listed(head);
  const voicedHeads = heads.some(({ text }) => VOICED.test(text));
  if (!head || (!guests && !voicedHeads)) {
    return null;
  }

  const singers: SuggestedPart[] = [];
  const part = (text: string, role: CreditRole, leadingJoin: string): SuggestedPart => {
    const voiced = VOICED.exec(text)?.groups;
    singers.push(
      ...(voiced ? listed(voiced.voices!.replaceAll("・", "、")) : []).map((voice) => ({
        name: voice.text,
        role: "vocalist" as const,
        roleLabel: "CV",
      })),
    );
    return {
      name: voiced?.name ?? text,
      role,
      ...(voiced && { creditedAs: text }),
      ...(leadingJoin && { leadingJoin }),
    };
  };
  const line = [
    ...(voicedHeads ? heads : [{ join: "", text: head }]).map(({ join, text }) =>
      part(text, "primary", join),
    ),
    // A join cannot hold the closing parenthesis of "A (feat. B)", so that form loses both.
    ...listed(guests).map(({ join, text }, index) =>
      part(
        text,
        "featured",
        index > 0 ? join : featuring!.groups?.open ? " feat. " : featuring![0],
      ),
    ),
  ];
  return [...line, ...singers];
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
