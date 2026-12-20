import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { CREDIT_ROLES, formatArtistCredits, type CreditRole } from "@streamist/core";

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

export function creditPayload(
  drafts: readonly CreditDraft[],
  artistNames?: ReadonlyMap<string, string>,
): CreditPayload[] {
  return drafts.map(({ artistId, role, roleLabel, creditedAs, leadingJoin }) => {
    const id = artistId.trim();
    const trimmedCreditedAs = creditedAs?.trim();
    const canonicalName = artistNames?.get(id);
    const effectiveCreditedAs =
      trimmedCreditedAs && trimmedCreditedAs !== canonicalName ? trimmedCreditedAs : undefined;
    return {
      artistId: id,
      role,
      ...(roleLabel?.trim() && { roleLabel: roleLabel.trim() }),
      ...(effectiveCreditedAs && { creditedAs: effectiveCreditedAs }),
      ...(leadingJoin && { leadingJoin }),
    };
  });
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

/** Groups credits by role in canonical order, keeping the order within each role. */
export function groupCreditsByRole<T extends { role: CreditRole }>(
  credits: readonly T[],
): { role: CreditRole; credits: T[] }[] {
  const byRole = new Map<CreditRole, T[]>();
  for (const credit of credits) {
    const list = byRole.get(credit.role);
    if (list) {
      list.push(credit);
    } else {
      byRole.set(credit.role, [credit]);
    }
  }
  return CREDIT_ROLES.flatMap((role) => {
    const grouped = byRole.get(role);
    return grouped ? [{ role, credits: grouped }] : [];
  });
}

/** Formats an artist's role labels on one track, using custom labels when given. */
export function formatCreditRoles(
  credits: readonly { role: CreditRole; roleLabel?: string | null | undefined }[],
  translate: (message: MessageDescriptor) => string,
): string {
  const labels = new Set<string>();
  for (const credit of credits) {
    const label = credit.roleLabel?.trim() || translate(creditRoleNames[credit.role]);
    if (label) {
      labels.add(label);
    }
  }
  return [...labels].join(", ");
}
