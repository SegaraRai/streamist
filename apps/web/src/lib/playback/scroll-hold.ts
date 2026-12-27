/** Hold duration (ms) after user scroll input while auto-following is active. */
const READING_MS = 4_000;

/** Shorter hold duration (ms) when user scrolls while auto-following is inactive. */
const ARRIVING_MS = 600;

const SCROLL_KEYS = new Set([" ", "ArrowDown", "ArrowUp", "End", "Home", "PageDown", "PageUp"]);

/**
 * Detects user-initiated scrolling on an auto-scrolling container so programmatic scrolling pauses
 * until the user finishes. Because DOM `scroll` events do not distinguish user vs. script scrolls,
 * this tracks wheel, touch, keyboard, and scrollbar-drag inputs.
 */
export class ScrollHold {
  readonly #onrelease: () => void;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #duration = READING_MS;

  constructor(onrelease: () => void) {
    this.#onrelease = onrelease;
  }

  get held(): boolean {
    return this.#timer !== null;
  }

  /** Cancels the hold immediately without invoking `onrelease`. */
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
        this.#duration = following() ? READING_MS : ARRIVING_MS;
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
    scroller.addEventListener(
      "pointerdown",
      (event) => {
        if ((event.target as Element).closest(".scrollbar-thumb")) {
          hold();
        }
      },
      options,
    );
    // Extend an active hold during inertial scrolling or scrollbar drags.
    scroller.addEventListener(
      "scroll",
      () => {
        if (this.held) {
          this.#extend();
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
      this.#onrelease();
    }, this.#duration);
  }
}
