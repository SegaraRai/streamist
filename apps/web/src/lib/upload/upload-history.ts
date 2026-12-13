import type { UploadIntent } from "#lib/offline/db.ts";

export const DEFAULT_COMPLETED_UPLOAD_HISTORY_LIMIT = 3;

export function completedUploadHistoryUpdate(total: number) {
  return {
    status: "completed" as const,
    loaded: total,
    file: null,
    checkpoint: null,
  };
}

export function visibleUploadIntents(
  intents: readonly UploadIntent[],
  showAllCompleted: boolean,
  completedLimit = DEFAULT_COMPLETED_UPLOAD_HISTORY_LIMIT,
): UploadIntent[] {
  let completedSeen = 0;
  return intents.filter((intent) => {
    if (intent.status !== "completed" || showAllCompleted) {
      return true;
    }
    completedSeen += 1;
    return completedSeen <= completedLimit;
  });
}

export function hiddenCompletedUploadCount(
  intents: readonly UploadIntent[],
  completedLimit = DEFAULT_COMPLETED_UPLOAD_HISTORY_LIMIT,
): number {
  const completed = intents.filter((intent) => intent.status === "completed").length;
  return Math.max(0, completed - completedLimit);
}
