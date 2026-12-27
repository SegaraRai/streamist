import type { Play } from "@streamist/core/playback";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { PlayRecorder, type PlaySubject } from "./recorder.ts";

let subject: PlaySubject | null;
let latest: { id: string; trackId: string } | null;
let saved: { play: Play; open: boolean }[];
let held: Set<string>;
let sent: number;
let recorder: PlayRecorder;

const track = (trackId: string) => ({ trackId, trackTitle: trackId }) as PlaySubject;
/** Simulates `seconds` of playback, sampling position at 4 Hz to match browser `timeupdate`. */
let position = 0;
function listen(seconds: number) {
  for (let step = 0; step < seconds * 4; step += 1) {
    vi.advanceTimersByTime(250);
    position += 0.25;
    recorder.sample(position);
  }
}
async function ended(): Promise<Play[]> {
  await recorder.settled();
  await Promise.resolve();
  return saved.filter(({ open }) => !open).map(({ play }) => play);
}

beforeEach(() => {
  vi.useFakeTimers();
  subject = track("a");
  latest = null;
  saved = [];
  held = new Set();
  sent = 0;
  position = 0;
  recorder = new PlayRecorder({
    subject: () => subject,
    latest: () => latest,
    hold: (id) => {
      held.add(id);
      return () => held.delete(id);
    },
    save: async (play, open) => {
      saved.push({ play, open });
    },
    onSaved: () => {
      sent += 1;
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

it("records listened duration while excluding pauses and seeks", async () => {
  const playId = recorder.begin("selected");
  listen(10);
  // Paused for 60 seconds: position does not advance.
  vi.advanceTimersByTime(60_000);
  recorder.resume(position);
  listen(5);
  position = 100;
  recorder.jump(position);
  listen(5);
  // Unannounced seek (e.g. from system media controls).
  position = 200;
  recorder.sample(position);
  recorder.end("next");
  expect(await ended()).toEqual([
    expect.objectContaining({
      playId,
      trackId: "a",
      listenedMs: 20_000,
      endPositionMs: 200_000,
      startReason: "selected",
      endReason: "next",
    }),
  ]);
  expect(held.size).toBe(0);
  expect(sent).toBe(1);
});

it("counts listened duration across infrequent background timer samples", async () => {
  recorder.begin("auto");
  vi.advanceTimersByTime(60_000);
  recorder.sample(60);
  recorder.end("finished");
  expect((await ended())[0]?.listenedMs).toBe(60_000);
});

it("periodically checkpoints an in-progress play as interrupted until finalized", async () => {
  recorder.begin("selected");
  listen(11);
  await recorder.settled();
  expect(saved.map(({ open }) => open)).toEqual([true, true]);
  expect(saved.at(-1)?.play).toMatchObject({ endReason: "interrupted" });
  expect(held).toEqual(new Set([saved[0]!.play.id]));
});

it("does not record a play if no audio was heard", async () => {
  recorder.begin("next");
  recorder.end("error");
  expect(await ended()).toEqual([]);
  expect(held.size).toBe(0);
});

it("continues a play transferred from another device, but starts a new play after finish", async () => {
  latest = { id: "play-of-phone", trackId: "a" };
  position = 30;
  expect(recorder.resume(position)).toBeNull();
  listen(5);
  recorder.end("transfer");
  // Transferred back to this page and played to completion.
  expect(recorder.resume(position)).toBeNull();
  listen(5);
  recorder.end("finished");
  // Replaying the single-track queue from 0 starts a new play ID.
  position = 0;
  const again = recorder.resume(position);
  listen(5);
  recorder.end("replaced");
  expect((await ended()).map(({ playId, startReason }) => [playId, startReason])).toEqual([
    ["play-of-phone", "resumed"],
    ["play-of-phone", "resumed"],
    [again, "selected"],
  ]);
  expect(again).not.toBe("play-of-phone");
});

it("records nothing when signed out", async () => {
  subject = null;
  expect(recorder.begin("selected")).toMatch(/^[\da-f-]{36}$/u);
  listen(10);
  recorder.end("finished");
  expect(await ended()).toEqual([]);
});

it("discards the active play record on sign-out", async () => {
  recorder.begin("selected");
  listen(2);
  recorder.discard();
  listen(10);
  recorder.end("replaced");
  await recorder.settled();
  expect(saved).toEqual([]);
  expect(held.size).toBe(0);
});
