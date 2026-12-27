/**
 * Signed upload URL TTL (seconds) for local client transcoding; guarantees no client upload can
 * arrive after this duration.
 */
export const LOCAL_UPLOAD_URL_SECONDS = 6 * 60 * 60;

export const CLOUD_LEASE = 30 * 60_000;

export function jobItemCanBeClaimed(
  status: string,
  leaseExpiresAt: number | null,
  now: number,
): boolean {
  return status === "pending" || (status === "running" && (leaseExpiresAt ?? 0) < now);
}

export function finalizeLeaseDecision(
  item:
    | {
        status: string;
        leaseOwner: string | null;
        attempt: number;
      }
    | undefined,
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
