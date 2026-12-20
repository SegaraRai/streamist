/**
 * How long a client converting a job on its own device may upload outputs: the signed upload
 * URLs it gets expire then, so nothing it converts arrives later than this.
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
