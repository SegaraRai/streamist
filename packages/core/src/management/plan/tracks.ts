import { TagIdsSchema } from "../../library/entities.ts";
import { LIMIT_EXCEEDED } from "../../limits.ts";
import { LibraryCommandPlanError, mergeDefined, type CommandOf, type PlanDraft } from "./draft.ts";

export function planTrackCommand(draft: PlanDraft, command: CommandOf<"track">): void {
  const { get, put, requireTags, removeTracks } = draft;

  switch (command.type) {
    case "track.update": {
      const track = get("track", command.trackId);
      if (command.patch.albumId) {
        get("album", command.patch.albumId);
      }
      for (const credit of command.patch.credits ?? []) {
        get("artist", credit.artistId);
      }
      requireTags(command.patch.tagIds);
      put(mergeDefined(track, command.patch));
      break;
    }
    case "track.batchUpdate": {
      for (const credit of command.patch.credits ?? []) {
        get("artist", credit.artistId);
      }
      requireTags(command.patch.addTagIds);
      const removed = new Set(command.patch.removeTagIds ?? []);
      const added = command.patch.addTagIds ?? [];
      for (const trackId of new Set(command.trackIds)) {
        const track = get("track", trackId);
        const currentTags = track.tagIds ?? [];
        const nextTags =
          added.length > 0 || removed.size > 0
            ? [...new Set([...currentTags.filter((id) => !removed.has(id)), ...added])]
            : currentTags;
        if (!TagIdsSchema.safeParse(nextTags).success) {
          throw new LibraryCommandPlanError(LIMIT_EXCEEDED);
        }
        put(
          mergeDefined(track, {
            ...(added.length > 0 || removed.size > 0 ? { tagIds: nextTags } : {}),
            ...(command.patch.genre !== undefined ? { genre: command.patch.genre } : {}),
            ...(command.patch.releaseDate !== undefined
              ? { releaseDate: command.patch.releaseDate }
              : {}),
            ...(command.patch.credits !== undefined ? { credits: command.patch.credits } : {}),
          }),
        );
      }
      break;
    }
    case "track.delete": {
      removeTracks(new Set([get("track", command.trackId).id]));
      break;
    }
  }
}
