import { InvalidArgumentError, Option, type Command } from "@commander-js/extra-typings";
import {
  MAX_QUEUE_PAGE,
  playbackPositionMs,
  type PlaybackCommand,
  type PlaybackControlRequest,
} from "@streamist/core/playback";
import { DeviceIdSchema, TrackIdSchema, type DeviceId } from "@streamist/core/primitives";
import pc from "picocolors";

import { HttpError } from "../auth/session.ts";
import type { PlaybackOverview } from "../shared/client.ts";
import { contextOf, type Context } from "../shared/context.ts";
import { formatDuration } from "../shared/format.ts";
import { intUpTo, nonNegativeInt } from "../shared/options.ts";

function parseDeviceId(value: string): DeviceId {
  const parsed = DeviceIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError("Expected a device ID; see streamist playback devices.");
  }
  return parsed.data;
}

function volume(value: string): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) {
    throw new InvalidArgumentError("Expected a volume from 0 to 100.");
  }
  return number / 100;
}

function seconds(value: string): number {
  const match = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/u.exec(value);
  if (!match) {
    throw new InvalidArgumentError("Expected seconds or m:ss.");
  }
  return Math.round((Number(match[1] ?? 0) * 60 + Number(match[2])) * 1000);
}

/** Summarizes the current playback overview with position evaluated at `serverTime`. */
function summary(overview: PlaybackOverview) {
  const { serverTime, devices, session } = overview;
  const state = session.state;
  return {
    devices,
    activeDeviceId: session.activeDeviceId,
    lastActiveDeviceId: session.lastActiveDeviceId,
    state: state && {
      currentTrackId: state.queue.currentTrackId,
      context: state.queue.context,
      /** Track IDs for a listed context, or null for a library-derived context. */
      contextTrackIds: state.queue.trackIds,
      playing: state.playing,
      positionMs: playbackPositionMs(state, serverTime),
      repeat: state.repeat,
      shuffled: state.shuffled,
    },
  };
}

function report(ctx: Context, overview: PlaybackOverview) {
  const result = summary(overview);
  ctx.out.data(result, () => {
    const active = result.devices.find(({ deviceId }) => deviceId === result.activeDeviceId);
    const state = result.state;
    ctx.out.fields([
      ["device", active ? active.name : pc.dim("none")],
      ["state", state ? (state.playing ? "playing" : "paused") : pc.dim("nothing queued")],
      ["track", state?.currentTrackId ?? undefined],
      ["position", state ? formatDuration(state.positionMs) : undefined],
      [
        "context",
        state?.context
          ? state.contextTrackIds
            ? `${state.context.kind} (${String(state.contextTrackIds.length)} tracks)`
            : state.context.kind
          : undefined,
      ],
      ["repeat", state?.repeat],
      ["shuffle", state ? String(state.shuffled) : undefined],
    ]);
  });
}

/** Sends a playback control request and surfaces 409 conflict messages directly. */
async function control(ctx: Context, request: PlaybackControlRequest) {
  try {
    report(ctx, await (await ctx.client()).controlPlayback(request));
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      const body = JSON.parse(error.body) as { error?: { message?: string } };
      throw new Error(body.error?.message ?? "No device could run the command", { cause: error });
    }
    throw error;
  }
}

function command(parent: Command, name: string, description: string, build: () => PlaybackCommand) {
  parent
    .command(name)
    .description(description)
    .action(async (_options, cmd) =>
      control(contextOf(cmd), { type: "command", command: build() }),
    );
}

export function registerPlayback(program: Command) {
  const playback = program
    .command("playback")
    .description("Inspect and control playback on connected devices");

  playback
    .command("status", { isDefault: true })
    .description("Show the active device, current track, and playback position")
    .action(async (_options, cmd) => {
      const ctx = contextOf(cmd);
      report(ctx, await (await ctx.client()).playback());
    });

  playback
    .command("queue")
    .description("List the playback queue in order, starting from the current track by default")
    .option("--offset <index>", "Start at this queue index", nonNegativeInt)
    .option(
      "--limit <count>",
      `Maximum number of tracks to list (1-${String(MAX_QUEUE_PAGE)})`,
      intUpTo(MAX_QUEUE_PAGE),
      50,
    )
    .action(async (options, cmd) => {
      const ctx = contextOf(cmd);
      const page = await (
        await ctx.client()
      ).playbackQueue({
        ...(options.offset === undefined ? {} : { offset: options.offset }),
        limit: options.limit,
      });
      ctx.out.data(page, () => {
        ctx.out.table(
          page.entries,
          [
            { header: "#", value: (e) => e.index + 1 },
            { header: "ENTRY", value: (e) => e.entryId },
            { header: "TRACK", value: (e) => e.trackId },
            {
              header: "",
              value: (e) =>
                e.index === page.currentIndex ? pc.green("playing") : e.user ? "queued" : "",
            },
          ],
          "Nothing is queued.",
        );
        const end = page.offset + page.entries.length;
        if (end < page.total) {
          ctx.out.info(
            `${String(page.offset + 1)}-${String(end)} of ${String(page.total)}; --offset ${String(end)} for more.`,
          );
        }
      });
    });

  playback
    .command("devices")
    .description("List connected devices")
    .action(async (_options, cmd) => {
      const ctx = contextOf(cmd);
      const { devices } = await (await ctx.client()).playback();
      ctx.out.data(devices, () => {
        ctx.out.table(
          devices,
          [
            { header: "ID", value: (d) => d.deviceId },
            { header: "NAME", value: (d) => d.name },
            { header: "KIND", value: (d) => d.kind },
            {
              header: "VOLUME",
              value: (d) => (d.volume === null ? "" : Math.round(d.volume * 100)),
            },
            { header: "", value: (d) => (d.active ? pc.green("playing") : "") },
          ],
          "No device is connected.",
        );
      });
    });

  playback
    .command("play")
    .description(
      "Resume playback or play specified tracks; uses the last active device if none is active",
    )
    .argument("[trackId...]", "Tracks to play in order, replacing the queue")
    .addOption(
      new Option("-d, --device <id>", "Target device to start when no device is active").argParser(
        parseDeviceId,
      ),
    )
    .action(async (trackIds, options, cmd) => {
      const ids = trackIds.map((id) => TrackIdSchema.parse(id));
      await control(contextOf(cmd), {
        type: "command",
        command:
          ids.length > 0
            ? {
                type: "playTracks",
                trackIds: ids,
                index: 0,
                context: {
                  kind: "tracks",
                  id: null,
                },
              }
            : {
                type: "play",
              },
        ...(options.device ? { deviceId: options.device } : {}),
      });
    });

  command(playback, "pause", "Pause the playing device", () => ({ type: "pause" }));
  command(playback, "next", "Skip to the next track", () => ({ type: "next" }));
  command(playback, "previous", "Go back to the previous track", () => ({ type: "previous" }));

  playback
    .command("seek")
    .description("Jump to a position in the current track")
    .argument("<position>", "Seconds or m:ss", seconds)
    .action(async (positionMs, _options, cmd) =>
      control(contextOf(cmd), { type: "command", command: { type: "seek", positionMs } }),
    );

  playback
    .command("repeat")
    .description("Set the repeat mode")
    .argument("<mode>", "off, all or one")
    .action(async (mode, _options, cmd) => {
      if (mode !== "off" && mode !== "all" && mode !== "one") {
        throw new InvalidArgumentError("Expected off, all or one.");
      }
      await control(contextOf(cmd), {
        type: "command",
        command: { type: "setRepeat", repeat: mode },
      });
    });

  playback
    .command("shuffle")
    .description("Turn shuffle on or off")
    .argument("<state>", "on or off")
    .action(async (state, _options, cmd) => {
      if (state !== "on" && state !== "off") {
        throw new InvalidArgumentError("Expected on or off.");
      }
      await control(contextOf(cmd), {
        type: "command",
        command: { type: "setShuffle", shuffled: state === "on" },
      });
    });

  playback
    .command("enqueue")
    .description("Add tracks to the queue")
    .argument("<trackId...>")
    .option("--next", "Right after the current track")
    .action(async (trackIds, options, cmd) =>
      control(contextOf(cmd), {
        type: "command",
        command: {
          type: "enqueue",
          trackIds: trackIds.map((id) => TrackIdSchema.parse(id)),
          next: options.next ?? false,
        },
      }),
    );

  playback
    .command("volume")
    .description("Set a device's volume")
    .argument("<percent>", "0 to 100", volume)
    .addOption(
      new Option("-d, --device <id>", "Target device ID (defaults to the active device)").argParser(
        parseDeviceId,
      ),
    )
    .action(async (value, options, cmd) => {
      const ctx = contextOf(cmd);
      const target =
        options.device ?? (await (await ctx.client()).playback()).session.activeDeviceId;
      if (!target) {
        throw new Error("No device is playing. Name one with --device.");
      }
      await control(ctx, {
        type: "command",
        command: { type: "setVolume", deviceId: target, volume: value },
      });
    });

  playback
    .command("transfer")
    .description("Move playback to another device, keeping the queue and position")
    .argument("<deviceId>", "Device ID", parseDeviceId)
    .option("--play", "Start playing on the target device")
    .option("--pause", "Pause on the target device")
    .action(async (target, options, cmd) =>
      control(contextOf(cmd), {
        type: "transfer",
        deviceId: target,
        ...(options.play ? { play: true } : options.pause ? { play: false } : {}),
      }),
    );
}
