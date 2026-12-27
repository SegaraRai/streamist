import { CREDIT_ROLES, isArtistLineCredit, type CreditRole } from "@streamist/core/library";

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

/** Whether two credits are shown in one list: the artist line, or the credits of one role. */
function inSameGroup(left: { role: CreditRole }, right: { role: CreditRole }): boolean {
  return isArtistLineCredit(left) ? isArtistLineCredit(right) : left.role === right.role;
}

/** Returns the credit shown right before (`-1`) or after (`1`) `credit` in its group. */
export function neighbouringCredit<T extends { key: string; role: CreditRole }>(
  credits: readonly T[],
  credit: T,
  direction: -1 | 1,
): T | undefined {
  const group = credits.filter((other) => inSameGroup(credit, other));
  return group[group.findIndex(({ key }) => key === credit.key) + direction];
}

/**
 * Moves a credit past its neighbour in the same group, as moving it past a credit shown elsewhere
 * would change nothing visible. A join is not shown on the first credit of a group, so when the
 * first one changes between credits of one role they swap joins: "A & B" becomes "B & A".
 */
export function moveCredit(
  credits: readonly CreditDraft[],
  key: string,
  direction: -1 | 1,
): CreditDraft[] {
  const moved = credits.find((credit) => credit.key === key);
  const neighbour = moved && neighbouringCredit(credits, moved, direction);
  if (!neighbour) {
    return [...credits];
  }
  const [first, second] = direction === -1 ? [neighbour, moved] : [moved, neighbour];
  const swapJoins = first.role === second.role && !neighbouringCredit(credits, first, -1);
  const withJoinOf = (credit: CreditDraft, other: CreditDraft) =>
    swapJoins ? { ...credit, leadingJoin: other.leadingJoin } : credit;
  return credits.flatMap((credit) => {
    if (credit.key === moved.key) {
      return [];
    }
    if (credit.key !== neighbour.key) {
      return [credit];
    }
    return [withJoinOf(second, first), withJoinOf(first, second)];
  });
}
