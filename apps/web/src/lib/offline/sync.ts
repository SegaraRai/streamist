import type { SyncEvent } from "@streamist/core/library";
import { reorder } from "@streamist/core/ordering";

export interface SyncPage {
  events: SyncEvent[];
  revision: number;
  hasGap: boolean;
}

export function prepareSyncPage(currentRevision: number, events: SyncEvent[]): SyncPage {
  const ordered = events.toSorted((left, right) => left.revision - right.revision);
  const hasGap = ordered.some((event, index) => event.revision !== currentRevision + index + 1);
  return {
    events: ordered,
    revision: ordered.at(-1)?.revision ?? currentRevision,
    hasGap,
  };
}

export function reorderIds(
  ids: readonly string[],
  itemId: string,
  position: { beforeId?: string; afterId?: string },
): string[] {
  return reorder(ids, { itemId, ...position });
}
