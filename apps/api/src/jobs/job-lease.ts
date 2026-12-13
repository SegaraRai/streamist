export function jobItemCanBeClaimed(
  status: string,
  leaseExpiresAt: number | null,
  now: number,
): boolean {
  return status === "pending" || (status === "running" && (leaseExpiresAt ?? 0) < now);
}

export function finalizeLeaseDecision(
  item: { status: string; leaseOwner: string | null; attempt: number } | undefined,
  owner: string,
  fence: number,
): "apply" | "duplicate" | "reject" {
  if (item?.status === "succeeded") {
    return "duplicate";
  }
  if (
    !owner ||
    !Number.isSafeInteger(fence) ||
    item?.status !== "running" ||
    item.leaseOwner !== owner ||
    item.attempt !== fence
  ) {
    return "reject";
  }
  return "apply";
}
