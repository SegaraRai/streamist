import type { Track } from "@streamist/client/library";
import { LIMITS } from "@streamist/core/limits";
import {
  currentEntry,
  isReferencedContext,
  type PlaybackCommand,
  type PlaybackContext,
  type QueueEdit,
} from "@streamist/core/playback";
import type { TrackId } from "@streamist/core/primitives";

import type { PlayerAudio, TrackChange } from "./audio.ts";
import type { PlayerQueue } from "./queue.ts";

/** Threshold (seconds) after which "previous" restarts the current track instead of going back. */
const RESTART_AFTER_SECONDS = 3;

/** Minimal track shape needed to build a play command from a list. */
export type ListedTrack = Pick<Track, "id">;

export interface CommandContext {
  readonly queue: PlayerQueue;
  readonly audio: PlayerAudio;
  readonly libraryTracks: () => readonly ListedTrack[];
  readonly markReady: () => void;
  readonly onTrackChanged: () => void;
  readonly persist: () => Promise<void>;
  readonly broadcast: () => void;
  readonly setLocalVolume: (volume: number) => void;
}

/**
 * Builds the `playContext` or `playTracks` command for playing a track within a list.
 * Referenced contexts (such as the whole library) only send their descriptor; listed contexts
 * slice to `LIMITS.playlistTracks` starting at the chosen track when needed.
 */
export function buildPlayCommand(
  track: ListedTrack,
  context: readonly ListedTrack[],
  options: {
    index?: number;
    source?: PlaybackContext | null;
  } = {},
): PlaybackCommand {
  let tracks: readonly ListedTrack[] = context;
  let index = options.index ?? context.findIndex(({ id }) => id === track.id);
  if (context[index]?.id !== track.id) {
    tracks = [track, ...context];
    index = 0;
  }
  const source = options.source ?? null;
  if (isReferencedContext(source) && source) {
    return {
      type: "playContext",
      context: source,
      index,
      trackId: track.id as TrackId,
    };
  }
  const start = index < LIMITS.playlistTracks ? 0 : index;
  const trackIds = tracks
    .slice(start, start + LIMITS.playlistTracks)
    .map(({ id }) => id as TrackId);
  return {
    type: "playTracks",
    trackIds,
    index: index - start,
    context: source,
  };
}

/**
 * Handles natural track completion: replays under repeat-one, otherwise advances.
 * Pass `continued = true` when the backend already gaplessly advanced into the next track.
 */
export async function onTrackEnded(ctx: CommandContext, continued = false): Promise<void> {
  if (ctx.queue.repeat === "one" && ctx.queue.current) {
    await (continued ? ctx.audio.continueCurrent("repeat") : ctx.audio.startCurrent("repeat"));
    return;
  }
  await playNextLocal(ctx, "ended", continued);
}

/** Advances to the next entry, or stops paused at the start of the queue when it ends. */
export async function playNextLocal(
  ctx: CommandContext,
  change: Extract<TrackChange, "ended" | "next" | "failed">,
  continued = false,
): Promise<void> {
  if (!currentEntry(ctx.queue.playQueue)) {
    return;
  }
  const { shared, ended } = ctx.queue.advance();
  ctx.queue.setShared(shared);
  ctx.onTrackChanged();
  if (ended) {
    await ctx.audio.stopAtCurrent(change);
    return;
  }
  await (continued ? ctx.audio.continueCurrent(change) : ctx.audio.startCurrent(change));
}

function applyEdit(ctx: CommandContext, edit: QueueEdit): void {
  if (!ctx.queue.edit(edit)) {
    return;
  }
  ctx.onTrackChanged();
  void ctx.persist();
  ctx.broadcast();
}

async function playPreviousLocal(ctx: CommandContext, restart: boolean): Promise<void> {
  if (!currentEntry(ctx.queue.playQueue)) {
    return;
  }
  const previous =
    restart && ctx.audio.position > RESTART_AFTER_SECONDS ? null : ctx.queue.previous();
  if (!previous) {
    ctx.audio.seek(0);
    return;
  }
  ctx.queue.leaveRepeatOne();
  ctx.queue.setShared(previous);
  ctx.onTrackChanged();
  await ctx.audio.startCurrent("previous");
}

async function removeEntriesLocal(ctx: CommandContext, entryIds: readonly number[]): Promise<void> {
  const removed = ctx.queue.removeEntries(entryIds);
  if (!removed) {
    return;
  }
  const { shared, currentRemoved } = removed;
  ctx.queue.setShared(shared);
  ctx.onTrackChanged();
  if (!currentRemoved) {
    void ctx.persist();
    ctx.broadcast();
    return;
  }
  if (ctx.audio.playing && currentEntry(shared.queue)) {
    await ctx.audio.startCurrent("removed");
  } else {
    await ctx.audio.stopAtCurrent("removed");
  }
}

/** Shared execution path for local actions, remote commands, and session activation. */
export async function executePlaybackCommand(
  ctx: CommandContext,
  command: PlaybackCommand,
): Promise<void> {
  switch (command.type) {
    case "play":
      if (!ctx.queue.current && ctx.queue.fetchesTracks) {
        const epoch = ctx.audio.epoch;
        await ctx.queue.recover();
        if (epoch !== ctx.audio.epoch) {
          return;
        }
        if (ctx.queue.current) {
          ctx.onTrackChanged();
        }
      }
      if (!ctx.queue.current) {
        if (ctx.queue.fetchesTracks) {
          const library: PlaybackContext = { kind: "library", id: null };
          const epoch = ctx.audio.epoch;
          const startedAt = await ctx.queue.prepareContext(library);
          if (epoch === ctx.audio.epoch) {
            ctx.markReady();
            ctx.queue.startContext(library, 0, null, startedAt);
            ctx.onTrackChanged();
            await ctx.audio.startCurrent("selected");
          }
          return;
        }
        const tracks = ctx.libraryTracks().slice(0, LIMITS.playlistTracks);
        if (tracks.length) {
          await executePlaybackCommand(ctx, {
            type: "playTracks",
            trackIds: tracks.map(({ id }) => id as TrackId),
            index: 0,
            context: null,
          });
        }
        return;
      }
      await ctx.audio.toggle(true);
      return;

    case "pause":
      await ctx.audio.toggle(false);
      return;

    case "seek":
      ctx.audio.seek(command.positionMs / 1000);
      return;

    case "next":
      ctx.queue.leaveRepeatOne();
      await playNextLocal(ctx, "next");
      return;

    case "previous":
      await playPreviousLocal(ctx, command.restart ?? true);
      return;

    case "playTracks":
      ctx.queue.leaveRepeatOne();
      ctx.markReady();
      ctx.queue.startTracks(command.trackIds, command.index, command.context ?? null);
      ctx.onTrackChanged();
      await ctx.audio.startCurrent("selected");
      return;

    case "playContext": {
      const epoch = ctx.audio.epoch;
      const startedAt = await ctx.queue.prepareContext(command.context);
      if (epoch !== ctx.audio.epoch) {
        return;
      }
      ctx.queue.leaveRepeatOne();
      ctx.markReady();
      ctx.queue.startContext(command.context, command.index, command.trackId, startedAt);
      ctx.onTrackChanged();
      await ctx.audio.startCurrent("selected");
      return;
    }

    case "skipToEntry": {
      const shared = ctx.queue.skip(command.entryId);
      if (shared) {
        ctx.queue.leaveRepeatOne();
        ctx.queue.setShared(shared);
        ctx.onTrackChanged();
        await ctx.audio.startCurrent("selected");
      }
      return;
    }

    case "setRepeat":
      ctx.queue.repeat = command.repeat;
      void ctx.persist();
      ctx.broadcast();
      return;

    case "setShuffle":
      if (command.shuffled !== ctx.queue.shuffle) {
        applyEdit(ctx, {
          type: "shuffle",
          on: command.shuffled,
        });
      }
      return;

    case "enqueue":
      applyEdit(ctx, {
        type: "enqueue",
        trackIds: command.trackIds,
        next: command.next,
      });
      return;

    case "removeEntries":
      await removeEntriesLocal(ctx, command.entryIds);
      return;

    case "moveEntry":
      applyEdit(ctx, {
        type: "move",
        entryId: command.entryId,
        to: command.to,
      });
      return;

    case "clearQueue":
      applyEdit(ctx, {
        type: "clear",
      });
      return;

    case "setVolume":
      ctx.setLocalVolume(command.volume);
      return;
  }
}
