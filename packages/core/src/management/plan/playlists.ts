import { entityKey } from "../../library/entity-key.ts";
import { LIMITS, LIMIT_EXCEEDED } from "../../limits.ts";
import { reorder } from "../../ordering.ts";
import type { TrackId } from "../../primitives.ts";
import {
  LibraryCommandPlanError,
  mergeDefined,
  unique,
  type CommandOf,
  type PlanDraft,
} from "./draft.ts";

export function planPlaylistCommand(draft: PlanDraft, command: CommandOf<"playlist">): void {
  const { writes, userId, occurredAt, createId, get, has, put, remove, removeOwnedImages } = draft;

  const newEntries = (trackIds: readonly TrackId[]) => {
    for (const trackId of unique(trackIds)) {
      get("track", trackId);
    }
    return trackIds.map((trackId) => ({ id: createId(), trackId }));
  };

  switch (command.type) {
    case "playlist.create": {
      if (has("playlist", command.playlistId)) {
        throw new LibraryCommandPlanError("already_exists");
      }
      put({
        entityType: "playlist",
        id: command.playlistId,
        userId,
        title: command.title,
        description: command.description ?? "",
        entries: newEntries(command.trackIds),
        revision: 0,
        createdAt: occurredAt,
        updatedAt: occurredAt,
      });
      break;
    }
    case "playlist.update": {
      const playlist = get("playlist", command.playlistId);
      put(mergeDefined(playlist, command.patch));
      break;
    }
    case "playlist.delete": {
      const playlist = get("playlist", command.playlistId);
      removeOwnedImages({ type: "playlist", id: playlist.id });
      remove(playlist);
      break;
    }
    case "playlist.tracks.add": {
      const playlist = get("playlist", command.playlistId);
      if (playlist.entries.length + command.trackIds.length > LIMITS.playlistTracks) {
        throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
      }
      put({
        ...playlist,
        entries: [...playlist.entries, ...newEntries(command.trackIds)],
      });
      break;
    }
    case "playlist.entries.remove": {
      const playlist = get("playlist", command.playlistId);
      const removed = new Set<string>(command.entryIds);
      put({
        ...playlist,
        entries: playlist.entries.filter(({ id }) => !removed.has(id)),
      });
      break;
    }
    case "playlist.entries.reorder": {
      const playlist = get("playlist", command.playlistId);
      const entryIds: string[] = playlist.entries.map(({ id }) => id);
      if (!entryIds.includes(command.entryId)) {
        throw new LibraryCommandPlanError("entry_not_in_playlist");
      }
      if (command.beforeId && command.afterId) {
        throw new LibraryCommandPlanError("ambiguous_anchor");
      }
      const anchor = command.beforeId ?? command.afterId;
      if (anchor && anchor !== command.entryId && !entryIds.includes(anchor)) {
        throw new LibraryCommandPlanError("anchor_not_found");
      }
      reorder(entryIds, {
        itemId: command.entryId,
        ...(command.beforeId ? { beforeId: command.beforeId } : {}),
        ...(command.afterId ? { afterId: command.afterId } : {}),
      });
      writes.set(entityKey("playlist", playlist.id), {
        type: "reorder",
        entityType: "playlist",
        entityId: playlist.id,
        field: "entries",
        itemId: command.entryId,
        ...(command.beforeId ? { beforeId: command.beforeId } : {}),
        ...(command.afterId ? { afterId: command.afterId } : {}),
      });
      break;
    }
  }
}
