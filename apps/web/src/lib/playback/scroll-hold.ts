/** Quiet time (ms) without user input or scrolling after which a user's scroll counts as finished. */
const SETTLE_MS = 600;

const SCROLL_KEYS = new Set([" ", "ArrowDown", "ArrowUp", "End", "Home", "PageDown", "PageUp"]);

export interface ScrollHoldCallbacks {
  /** Invoked for each scroll by the user that began while auto-follow was active. */
  onscroll: () => void;
  /** Invoked once the user's scroll has finished. */
  onsettle: () => void;
}

/**
 * Detects user-initiated scrolling on an auto-scrolling container so programmatic scrolling pauses
 * until the user finishes. Because DOM `scroll` events do not distinguish user vs. script scrolls,
 * this tracks wheel, touch, keyboard, and scrollbar-drag inputs.
 */
export class ScrollHold {
  readonly #callbacks: ScrollHoldCallbacks;
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the current hold began while auto-scrolling, rather than on the way to the content. */
  #reports = false;

  constructor(callbacks: ScrollHoldCallbacks) {
    this.#callbacks = callbacks;
  }

  get held(): boolean {
    return this.#timer !== null;
  }

  /** Cancels the hold immediately without invoking `onsettle`. */
  release(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }

  /** Attaches input listeners to `scroller` and returns a cleanup function. */
  watch(scroller: HTMLElement, following: () => boolean): () => void {
    const hold = () => {
      if (!this.held) {
        this.#reports = following();
      }
      this.#extend();
    };
    const events = new AbortController();
    const options = {
      passive: true,
      capture: true,
      signal: events.signal,
    };
    scroller.addEventListener("wheel", hold, options);
    scroller.addEventListener("touchmove", hold, options);
    scroller.addEventListener(
      "keydown",
      (event) => {
        // Let Space activate focused buttons or links instead of triggering scroll hold.
        const presses = event.key === " " && (event.target as Element).closest("button, a");
        if (SCROLL_KEYS.has(event.key) && !presses) {
          hold();
        }
      },
      options,
    );
    const drag = (event: PointerEvent) => {
      if (event.buttons && (event.target as Element).closest(".scrollbar-thumb")) {
        hold();
      }
    };
    scroller.addEventListener("pointerdown", drag, options);
    scroller.addEventListener("pointermove", drag, options);
    scroller.addEventListener(
      "scroll",
      () => {
        if (!this.held) {
          return;
        }
        // Extend an active hold during inertial scrolling or scrollbar drags.
        this.#extend();
        if (this.#reports) {
          this.#callbacks.onscroll();
        }
      },
      options,
    );
    return () => {
      events.abort();
      this.release();
    };
  }

  #extend(): void {
    this.release();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#callbacks.onsettle();
    }, SETTLE_MS);
  }
}
