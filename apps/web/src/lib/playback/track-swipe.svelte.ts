import type { Track } from "@streamist/client";
import { tick, untrack } from "svelte";
import type { Attachment } from "svelte/attachments";

import { drawerSettleDuration, isNativeGestureEdge } from "#lib/shell/drawer-gesture.ts";

import type { PlayerState } from "./player/player-state.svelte.ts";
import type { QueueListItem } from "./player/queue-list.svelte.ts";

/** Rubber-band drag multiplier when swiping past the first or last track. */
const RESISTANCE = 0.22;
/** Timeout (ms) to hold the target track in view while waiting for a remote device to switch. */
const REMOTE_WAIT_MILLIS = 2_500;
/** Slide animation duration (ms) when tracks change via buttons or shortcuts. */
const SLIDE_MILLIS = 320;

interface SwipeTarget {
  readonly track: Track;
  /** Starts the track. */
  readonly play: () => Promise<void>;
}

/**
 * Horizontal touch-swipe controller for skipping between adjacent tracks. Tracks follow pointer
 * movement and either settle onto the neighbor or spring back. Must be created during component init.
 */
export class TrackSwipe {
  /** Horizontal translation offset in pixels. */
  offset = $state(0);
  /** CSS transition duration in milliseconds (0 while actively dragging). */
  duration = $state(0);
  /** Adjacent queue entries (previous and next) once their track metadata is loaded. */
  readonly neighbors = $derived.by(() => {
    const { previous, next } = this.#player.neighbors;
    const skipTo = ({ entryId }: QueueListItem) => this.#player.skipTo(entryId);
    const shown = (item: QueueListItem | null, play = skipTo): SwipeTarget | null =>
      item?.track ? { track: item.track, play: () => play(item) } : null;
    return {
      // Before the first entry comes another pass, which has the same entry IDs as this one.
      previous: shown(
        previous,
        this.#player.currentIndex === 0
          ? () => this.#player.playPrevious({ restart: false })
          : skipTo,
      ),
      next: shown(next),
    };
  });
  /** Distance in pixels between adjacent track panes. */
  distance: () => number = () => innerWidth;

  readonly #player: PlayerState;
  #currentId: string | undefined;
  /** Previous and next track IDs from the last render, used to infer slide direction on track changes. */
  #around: {
    previous?: string | undefined;
    next?: string | undefined;
  } = {};
  /** True when `#settling` is a button-triggered slide that can be interrupted by another skip. */
  #sliding = false;
  #touchId: number | null = null;
  #axis: "horizontal" | "vertical" | null = null;
  #startX = 0;
  #startY = 0;
  #lastX = 0;
  #lastTime = 0;
  #velocity = 0;
  #settling: {
    target: SwipeTarget | null;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(player: PlayerState) {
    this.#player = player;
    this.#currentId = player.current?.id;
    // Run before DOM updates so track-change animations start without an intermediate jump.
    $effect.pre(() => {
      const id = player.current?.id;
      const { previous, next } = this.neighbors;
      untrack(() => {
        if (id !== this.#currentId) {
          // Animate non-swipe track changes (buttons, shortcuts, auto-advance) like a swipe.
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

  /** True while offset or transition is active and neighbor panes should be visible. */
  get moving(): boolean {
    return this.offset !== 0 || this.duration !== 0;
  }

  /** True while actively dragging (non-zero offset with 0ms transition duration). */
  get following(): boolean {
    return this.offset !== 0 && this.duration === 0;
  }

  /** Incoming neighbor track and normalized progress (0 to 1) during a swipe. */
  get toward(): { track: Track; amount: number } | null {
    const track = this.offset === 0 ? null : (this.#toward(this.offset)?.track ?? null);
    return (
      track && {
        track,
        amount: Math.min(1, Math.abs(this.offset) / this.distance()),
      }
    );
  }

  /** Svelte attachment that binds touch gesture listeners to the swipe container. */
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
    // Commit any in-progress settle immediately so a rapid second swipe starts from the new track.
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
    // Zero out velocity if the finger paused for >= 80ms before lifting.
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

  /** Returns the neighbor track revealed by a horizontal drag of `delta` pixels. */
  #toward(delta: number): SwipeTarget | null {
    return delta > 0 ? this.neighbors.previous : this.neighbors.next;
  }

  #settle(target: SwipeTarget | null, velocity: number) {
    clearTimeout(this.#settling?.timer);
    const distance = this.distance();
    const end = target ? Math.sign(this.offset) * distance : 0;
    const remaining = Math.abs(end - this.offset) / Math.max(1, distance);
    const duration = matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 0
      : drawerSettleDuration(remaining, false, velocity, distance);
    this.duration = duration;
    this.offset = end;
    this.#settling = {
      target,
      timer: setTimeout(() => this.#finish(), duration),
    };
  }

  /** Completes the active settle transition and skips playback to the target track if any. */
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
    void target.play();
    if (this.#player.current?.id === target.track.id) {
      this.#currentId = target.track.id;
      this.#reset();
    } else {
      // Remote device playback: hold visual position until the hub confirms the track change.
      this.#settling = {
        target: null,
        timer: setTimeout(() => this.#settle(null, 0), REMOTE_WAIT_MILLIS),
      };
    }
  }

  /**
   * Slides the new current track into view (`direction = 1` from the right for next, `-1` from
   * the left for previous).
   */
  #slideIn(direction: 1 | -1) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    this.duration = 0;
    const start = direction * this.distance();
    this.offset = start;
    // Force layout at the start offset before enabling the transition to 0.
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
