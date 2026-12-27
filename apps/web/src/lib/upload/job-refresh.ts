export interface JobRefreshResult {
  active: boolean;
}

export interface JobRefreshLoopOptions {
  activeIntervalMs?: number;
  maxActiveIntervalMs?: number;
  idleIntervalMs?: number;
  /** Fallback polling interval (ms) for active jobs while push notifications are connected. */
  notifiedIntervalMs?: number;
  /** Returns true when hub push notifications are active and calling `wake()` on job changes. */
  isNotified?: () => boolean;
  maxRetryIntervalMs?: number;
  isPaused?: () => boolean;
  setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

/**
 * Keeps job state fresh without overlapping requests.
 *
 * Active jobs are refreshed frequently at first and less often the longer they
 * run, while an idle or background page backs off. `wake` is intended for visibility, connectivity, and locally-triggered
 * job changes so the UI does not wait for the next scheduled refresh.
 */
export class JobRefreshLoop {
  readonly #activeIntervalMs: number;
  readonly #maxActiveIntervalMs: number;
  readonly #idleIntervalMs: number;
  readonly #notifiedIntervalMs: number;
  readonly #isNotified: () => boolean;
  readonly #maxRetryIntervalMs: number;
  readonly #setTimer: NonNullable<JobRefreshLoopOptions["setTimer"]>;
  readonly #clearTimer: NonNullable<JobRefreshLoopOptions["clearTimer"]>;
  readonly #isPaused: () => boolean;
  readonly #refresh: () => Promise<JobRefreshResult>;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #running = false;
  #refreshing = false;
  #refreshRequested = false;
  #failures = 0;
  /** Number of consecutive refreshes that observed active jobs (drives active backoff). */
  #activeRefreshes = 0;

  constructor(refresh: () => Promise<JobRefreshResult>, options: JobRefreshLoopOptions = {}) {
    this.#refresh = refresh;
    this.#activeIntervalMs = options.activeIntervalMs ?? 2_000;
    this.#maxActiveIntervalMs = options.maxActiveIntervalMs ?? 10_000;
    this.#idleIntervalMs = options.idleIntervalMs ?? 30_000;
    this.#notifiedIntervalMs = options.notifiedIntervalMs ?? 60_000;
    this.#isNotified = options.isNotified ?? (() => false);
    this.#maxRetryIntervalMs = options.maxRetryIntervalMs ?? 60_000;
    this.#isPaused = options.isPaused ?? (() => false);
    this.#setTimer =
      options.setTimer ?? ((callback, delay) => globalThis.setTimeout(callback, delay));
    this.#clearTimer = options.clearTimer ?? ((timer) => globalThis.clearTimeout(timer));
  }

  start(): void {
    if (this.#running) {
      return;
    }
    this.#running = true;
    void this.#tick();
  }

  stop(): void {
    this.#running = false;
    this.#refreshRequested = false;
    this.#cancelTimer();
  }

  wake(): void {
    if (!this.#running) {
      return;
    }
    this.#cancelTimer();
    this.#activeRefreshes = 0;
    if (this.#refreshing) {
      this.#refreshRequested = true;
      return;
    }
    void this.#tick();
  }

  async #tick(): Promise<void> {
    if (!this.#running || this.#refreshing) {
      return;
    }
    if (this.#isPaused()) {
      this.#schedule(this.#idleIntervalMs);
      return;
    }
    this.#refreshing = true;
    let nextDelay = this.#idleIntervalMs;
    try {
      const result = await this.#refresh();
      this.#failures = 0;
      nextDelay = !result.active
        ? this.#idleIntervalMs
        : this.#isNotified()
          ? this.#notifiedIntervalMs
          : Math.min(
              this.#maxActiveIntervalMs,
              this.#activeIntervalMs * 1.25 ** Math.min(this.#activeRefreshes, 16),
            );
      this.#activeRefreshes = result.active ? this.#activeRefreshes + 1 : 0;
    } catch {
      this.#failures += 1;
      nextDelay = Math.min(
        this.#maxRetryIntervalMs,
        this.#activeIntervalMs * 2 ** Math.min(this.#failures, 8),
      );
    } finally {
      this.#refreshing = false;
    }
    if (!this.#running) {
      return;
    }
    if (this.#refreshRequested) {
      this.#refreshRequested = false;
      void this.#tick();
      return;
    }
    this.#schedule(nextDelay);
  }

  #schedule(delay: number): void {
    this.#cancelTimer();
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      void this.#tick();
    }, delay);
  }

  #cancelTimer(): void {
    if (this.#timer === null) {
      return;
    }
    this.#clearTimer(this.#timer);
    this.#timer = null;
  }
}

/**
 * Merges a refreshed first page of jobs with previously loaded older pages, dropping removed
 * jobs that no longer appear on the newest page.
 */
export function mergeJobPage<T extends { id: string }>(
  shown: readonly T[],
  newest: readonly T[],
  hasMore: boolean,
): T[] {
  if (!hasMore) {
    return [...newest];
  }
  const ids = new Set(newest.map(({ id }) => id));
  const boundary = shown.findIndex(({ id }) => id === newest.at(-1)?.id);
  return [...newest, ...shown.slice(boundary + 1).filter(({ id }) => !ids.has(id))];
}
