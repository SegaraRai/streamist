/** In-flight or error status for a load operation. */
export type Reading =
  | {
      status: "loading";
    }
  | {
      status: "failed";
      error: unknown;
    };

/**
 * Discriminated union representing async load state. Callers must narrow the status before reading
 * `value`, and partial data has its own type `Part`.
 */
export type Load<T, Part = never> =
  /** Idle state when no request is active (e.g. a closed dialog). */
  | {
      status: "idle";
    }
  /** No data loaded yet, either in flight or failed. */
  | Reading
  /** Partial or fallback data (such as the previous query's result) while loading. */
  | {
      status: "partial";
      value: Part;
      rest: Reading;
    }
  /**
   * Complete data. When `refresh` is non-null, the data may be stale (refreshing, failed, or
   * `"due"` for re-fetch). Null means up to date.
   */
  | {
      status: "ready";
      value: T;
      refresh: Reading | { status: "due" } | null;
    };

/** Loadable resource interface consumed by loading/error placeholder components. */
export interface Loadable<T = unknown, Part = unknown> {
  readonly state: Load<T, Part>;
  /** Retries or refreshes the request. */
  retry(): void;
}

/** Returns any available data (including stale or partial) for display only; do not use as a base for edits. */
export function shown<T, Part>(load: Load<T, Part>): T | Part | null {
  return load.status === "ready" || load.status === "partial" ? load.value : null;
}

/** Returns complete, up-to-date data, or null. */
export function fresh<T>(load: Load<T, unknown>): T | null {
  return load.status === "ready" && load.refresh === null ? load.value : null;
}

/** Returns whether a request is currently in flight. */
export function isReading(load: Load<unknown, unknown>): boolean {
  switch (load.status) {
    case "idle":
    case "failed":
      return false;
    case "loading":
      return true;
    case "partial":
      return load.rest.status === "loading";
    case "ready":
      return load.refresh?.status === "loading";
    default:
      return load satisfies never;
  }
}

/** Returns the error from the last failed fetch, or null (regardless of whether cached data exists). */
export function failureOf(load: Load<unknown, unknown>): { error: unknown } | null {
  const last =
    load.status === "partial" ? load.rest : load.status === "ready" ? load.refresh : load;
  return last?.status === "failed" ? last : null;
}

/** Visual state to render for a loadable resource: content, placeholder, or error. */
export type Appearance = "waiting" | "failed" | "outdated" | "shown";

/**
 * Maps a `Load` state to a consistent UI presentation state. `"outdated"` indicates stale data
 * whose refresh failed.
 */
export function appearance(load: Load<unknown, unknown>): Appearance {
  switch (load.status) {
    // Treat idle as loading because the rendering component is about to initiate a fetch.
    case "idle":
    case "loading":
      return "waiting";
    case "failed":
      return "failed";
    case "partial":
      return load.rest.status === "failed" ? "failed" : "shown";
    case "ready":
      return load.refresh?.status === "failed" ? "outdated" : "shown";
    default:
      return load satisfies never;
  }
}
