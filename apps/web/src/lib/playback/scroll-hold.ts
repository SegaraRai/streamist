/** How long after the user last scrolled the scroller is theirs. */
const READING_MS = 4_000;

/** The same for a scroll that only brings what follows by itself into view. */
const ARRIVING_MS = 600;

const SCROLL_KEYS = new Set([" ", "ArrowDown", "ArrowUp", "End", "Home", "PageDown", "PageUp"]);

/**
 * Tells when the user scrolls something that otherwise scrolls by itself, so that it holds still
 * for them. Scroll events alone do not say who scrolls, so this goes by what a user does.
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

  /** Gives the scroller back at once, without calling `onrelease`. */
  release(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }

  /** Watches a scroller, whose content follows by itself only while `following` says so. */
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
        // Space on a button presses it instead.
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
    // Momentum, and dragging the scrollbar, go on without any of the above.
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
