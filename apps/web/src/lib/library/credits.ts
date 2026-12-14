import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { formatArtistCredits, type CreditRole } from "@streamist/core";

export const creditRoleNames: Record<CreditRole, MessageDescriptor> = {
  primary: msg`Primary artist`,
  featured: msg`Featured artist`,
  remixer: msg`Remixer`,
  composer: msg`Composer`,
  lyricist: msg`Lyricist`,
  arranger: msg`Arranger`,
  producer: msg`Producer`,
  performer: msg`Performer`,
  conductor: msg`Conductor`,
  other: msg`Other`,
};

export interface CreditDraft extends CreditPayload {
  key: string;
}

export interface CreditPayload {
  artistId: string;
  role: CreditRole;
  roleLabel?: string | null | undefined;
  creditedAs?: string | null | undefined;
  leadingJoin?: string | null | undefined;
}

export function creditDrafts(credits: readonly CreditPayload[]): CreditDraft[] {
  return credits.map((credit, index) => ({
    key: `credit-${index}`,
    artistId: credit.artistId,
    role: credit.role,
    ...(credit.roleLabel && { roleLabel: credit.roleLabel }),
    ...(credit.creditedAs && { creditedAs: credit.creditedAs }),
    ...(typeof credit.leadingJoin === "string" && { leadingJoin: credit.leadingJoin }),
  }));
}

export function creditPayload(drafts: readonly CreditDraft[]): CreditPayload[] {
  return drafts.map(({ artistId, role, roleLabel, creditedAs, leadingJoin }) => ({
    artistId: artistId.trim(),
    role,
    ...(roleLabel?.trim() && { roleLabel: roleLabel.trim() }),
    ...(creditedAs?.trim() && { creditedAs: creditedAs.trim() }),
    ...(leadingJoin && { leadingJoin }),
  }));
}

export function creditsAreValid(drafts: readonly CreditDraft[]): boolean {
  return (
    drafts.every(({ artistId }) => Boolean(artistId.trim())) &&
    drafts.some(({ role }) => role === "primary")
  );
}

export function displayCredits(
  credits: readonly (CreditPayload & { artistName: string })[],
  fallback: string,
) {
  return formatArtistCredits(credits) || fallback;
}

export function creditSearchText(
  credits?: readonly (CreditPayload & { artistName: string; aliases?: string[] | undefined })[],
) {
  return (
    credits?.flatMap((c) => [c.artistName, c.creditedAs, ...(c.aliases ?? [])]).join(" ") ?? ""
  );
}
