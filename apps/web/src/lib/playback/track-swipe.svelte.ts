import type { PlaybackQueueItem } from "@streamist/client/playback-presentation";
import { tick, untrack } from "svelte";
import type { Attachment } from "svelte/attachments";

import { drawerSettleDuration, isNativeGestureEdge } from "#lib/shell/drawer-gesture.ts";
import type { Track } from "#lib/types.ts";

import type { PlayerState } from "./player-state.svelte.ts";
import { queueNeighbors } from "./queue-neighbors.ts";

/** How far a drag moves the tracks when there is none on that side. */
const RESISTANCE = 0.22;
/** How long to show the track swiped to while another device is still switching to it. */
const REMOTE_WAIT_MILLIS = 2_500;
/** How long a track that the buttons moved to takes to slide in. */
const SLIDE_MILLIS = 320;

/**
 * Swiping sideways between tracks. The tracks follow the finger, and letting go either moves on to
 * the neighbor or springs back. Create it while a component initializes.
 */
export class TrackSwipe {
  /** How far the tracks are from their place, in pixels. */
  offset = $state(0);
  /** How long they take to get to `offset`, in milliseconds; 0 while they follow the finger. */
  duration = $state(0);
  readonly neighbors = $derived.by(() =>
    queueNeighbors(this.#player.queue, this.#player.currentIndex, {
      repeat: this.#player.repeat,
      shuffle: this.#player.shuffle,
    }),
  );
  /** The width from one track to the next. */
  distance: () => number = () => innerWidth;

  readonly #player: PlayerState;
  #currentId: string | undefined;
  /** The tracks on either side of the current one, as they last were. */
  #around: {
    previous?: string;
    next?: string;
  } = {};
  /** Whether `#settling` is a slide the buttons started, which another press may follow. */
  #sliding = false;
  #touchId: number | null = null;
  #axis: "horizontal" | "vertical" | null = null;
  #startX = 0;
  #startY = 0;
  #lastX = 0;
  #lastTime = 0;
  #velocity = 0;
  #settling: {
    target: PlaybackQueueItem<Track> | null;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(player: PlayerState) {
    this.#player = player;
    this.#currentId = player.current?.id;
    // Before the new current track renders in its place, so that nothing moves twice.
    $effect.pre(() => {
      const id = player.current?.id;
      const { previous, next } = this.neighbors;
      untrack(() => {
        if (id !== this.#currentId) {
          // Moved by the buttons, a shortcut or the end of a track rather than by a swipe: the
          // tracks slide as a swipe would have moved them.
          const direction =
            this.#settling && !this.#sliding
              ? 0
              : id === this.#around.next
                ? 1
                : id === this.#around.previous
                  ? -1
                  : 0;
          this.#currentId = id;
          this.#reset();
          if (direction !== 0) {
            this.#slideIn(direction);
          }
        }
        this.#around = {
          previous: previous?.track.id,
          next: next?.track.id,
        };
      });
    });
    $effect(() => () => {
      clearTimeout(this.#settling?.timer);
    });
  }

  /** Whether neighbors may be in sight. */
  get moving(): boolean {
    return this.offset !== 0 || this.duration !== 0;
  }

  /** Whether the tracks follow a finger right now, rather than move by themselves. */
  get following(): boolean {
    return this.offset !== 0 && this.duration === 0;
  }

  /** The track coming into sight and how much of the way to it is done, from 0 to 1. */
  get toward(): { track: Track; amount: number } | null {
    const track = this.offset === 0 ? null : (this.#toward(this.offset)?.track ?? null);
    return (
      track && {
        track,
        amount: Math.min(1, Math.abs(this.offset) / this.distance()),
      }
    );
  }

  /** Listens on the element whose touches move the tracks. */
  readonly gesture: Attachment<HTMLElement> = (node) => {
    const start = (event: TouchEvent) => this.#start(event);
    const move = (event: TouchEvent) => this.#move(event);
    const end = (event: TouchEvent) => this.#end(event);
    const cancel = () => {
      if (this.#axis === "horizontal") {
        this.#settle(null, 0);
      }
      this.#touchId = null;
    };

    node.addEventListener("touchstart", start, { passive: true });
    node.addEventListener("touchmove", move, { passive: false });
    node.addEventListener("touchend", end, { passive: true });
    node.addEventListener("touchcancel", cancel, { passive: true });
    return () => {
      node.removeEventListener("touchstart", start);
      node.removeEventListener("touchmove", move);
      node.removeEventListener("touchend", end);
      node.removeEventListener("touchcancel", cancel);
    };
  };

  #start(event: TouchEvent) {
    // A second swipe right after the first starts from the track that one led to.
    this.#finish();
    const touch = event.touches[0];
    if (
      event.touches.length !== 1 ||
      !touch ||
      this.#settling ||
      isNativeGestureEdge(touch.clientX, innerWidth, 16) ||
      (event.target instanceof Element && event.target.closest("[role=slider], [popover], dialog"))
    ) {
      if (this.#axis === "horizontal" && this.#touchId !== null) {
        this.#settle(null, 0);
      }
      this.#touchId = null;
      return;
    }
    this.#touchId = touch.identifier;
    this.#axis = null;
    this.#startX = this.#lastX = touch.clientX;
    this.#startY = touch.clientY;
    this.#lastTime = event.timeStamp;
    this.#velocity = 0;
  }

  #move(event: TouchEvent) {
    const touch = this.#touch(event.touches);
    if (!touch) {
      return;
    }
    const deltaX = touch.clientX - this.#startX;
    const deltaY = touch.clientY - this.#startY;
    if (!this.#axis && Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= 6) {
      this.#axis = Math.abs(deltaX) > Math.abs(deltaY) * 1.15 ? "horizontal" : "vertical";
    }
    if (this.#axis !== "horizontal") {
      return;
    }
    event.preventDefault();
    const elapsed = Math.max(1, event.timeStamp - this.#lastTime);
    this.#velocity = this.#velocity * 0.4 + ((touch.clientX - this.#lastX) / elapsed) * 0.6;
    this.#lastX = touch.clientX;
    this.#lastTime = event.timeStamp;
    const distance = this.distance();
    this.duration = 0;
    this.offset = this.#toward(deltaX)
      ? Math.max(-distance, Math.min(distance, deltaX))
      : deltaX * RESISTANCE;
  }

  #end(event: TouchEvent) {
    const touch = this.#touch(event.changedTouches);
    if (!touch) {
      return;
    }
    this.#touchId = null;
    if (this.#axis !== "horizontal") {
      return;
    }
    // A finger that rested before it left the screen throws nothing.
    const velocity = event.timeStamp - this.#lastTime >= 80 ? 0 : this.#velocity;
    const delta = touch.clientX - this.#startX;
    const projected = delta + velocity * 160;
    const enough =
      Math.abs(projected) >= Math.min(96, this.distance() * 0.35) &&
      Math.sign(projected) === Math.sign(delta);
    this.#settle(enough ? this.#toward(delta) : null, velocity);
  }

  #touch(touches: TouchList): Touch | undefined {
    return Array.from(touches).find(({ identifier }) => identifier === this.#touchId);
  }

  /** The track a drag in this direction uncovers. */
  #toward(delta: number): PlaybackQueueItem<Track> | null {
    return delta > 0 ? this.neighbors.previous : this.neighbors.next;
  }

  #settle(target: PlaybackQueueItem<Track> | null, velocity: number) {
    clearTimeout(this.#settling?.timer);
    const distance = this.distance();
    const end = target ? Math.sign(this.offset) * distance : 0;
    const remaining = Math.abs(end - this.offset) / Math.max(1, distance);
    const duration = matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 0
      : drawerSettleDuration(remaining, false, velocity, distance);
    this.duration = duration;
    this.offset = end;
    this.#settling = { target, timer: setTimeout(() => this.#finish(), duration) };
  }

  /** Ends the move that is under way, and plays the track it led to. */
  #finish() {
    if (!this.#settling) {
      return;
    }
    const { target, timer } = this.#settling;
    clearTimeout(timer);
    if (!target) {
      this.#reset();
      return;
    }
    void this.#player.skipTo(target.entryId);
    if (this.#player.current?.id === target.track.id) {
      this.#currentId = target.track.id;
      this.#reset();
    } else {
      // Another device plays: the change arrives once it has switched.
      this.#settling = {
        target: null,
        timer: setTimeout(() => this.#settle(null, 0), REMOTE_WAIT_MILLIS),
      };
    }
  }

  /**
   * Shows the track that was current where it stood, then slides the new one in: from the right
   * for the next track (`direction` 1), from the left for the previous one.
   */
  #slideIn(direction: 1 | -1) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    this.duration = 0;
    const start = direction * this.distance();
    this.offset = start;
    // The start is laid out first, so that the move from it to the end is animated.
    void tick().then(() => {
      if (this.#sliding && this.offset === start) {
        document.body.getBoundingClientRect();
        this.duration = SLIDE_MILLIS;
        this.offset = 0;
      }
    });
    this.#settling = {
      target: null,
      timer: setTimeout(() => {
        this.#reset();
      }, SLIDE_MILLIS + 50),
    };
    this.#sliding = true;
  }

  #reset() {
    clearTimeout(this.#settling?.timer);
    this.#settling = null;
    this.#sliding = false;
    this.#touchId = null;
    this.#axis = null;
    this.duration = 0;
    this.offset = 0;
  }
}
