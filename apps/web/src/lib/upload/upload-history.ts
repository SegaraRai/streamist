import type { UploadIntent } from "#lib/offline/db.ts";

import { inUploadOrder } from "./upload-plan.ts";

export const DEFAULT_COMPLETED_UPLOAD_HISTORY_LIMIT = 3;

export function completedUploadHistoryUpdate(total: number) {
  return {
    status: "completed" as const,
    loaded: total,
    file: null,
    checkpoint: null,
  };
}

/** Maximum number of queued upload intents rendered in the queue UI at once. */
export const WAITING_UPLOAD_LIMIT = 10;

/** Returns upload intents to display: newest imports first, with files in upload order. */
export function visibleUploadIntents(
  intents: readonly UploadIntent[],
  showAllCompleted: boolean,
  completedLimit = DEFAULT_COMPLETED_UPLOAD_HISTORY_LIMIT,
): UploadIntent[] {
  const listed = intents.toSorted(
    (left, right) => right.createdAt.localeCompare(left.createdAt) || left.order - right.order,
  );
  // Select only the next WAITING_UPLOAD_LIMIT queued files in actual upload order.
  const waiting = new Set(
    listed
      .filter(({ status }) => status === "queued")
      .toSorted(inUploadOrder)
      .slice(0, WAITING_UPLOAD_LIMIT),
  );
  let completedSeen = 0;
  return listed.filter((intent) => {
    if (intent.status === "queued") {
      return waiting.has(intent);
    }
    if (intent.status !== "completed" || showAllCompleted) {
      return true;
    }
    completedSeen += 1;
    return completedSeen <= completedLimit;
  });
}

export function hiddenWaitingUploadCount(intents: readonly UploadIntent[]): number {
  const waiting = intents.filter(({ status }) => status === "queued").length;
  return Math.max(0, waiting - WAITING_UPLOAD_LIMIT);
}

export function hiddenCompletedUploadCount(
  intents: readonly UploadIntent[],
  completedLimit = DEFAULT_COMPLETED_UPLOAD_HISTORY_LIMIT,
): number {
  const completed = intents.filter((intent) => intent.status === "completed").length;
  return Math.max(0, completed - completedLimit);
}
