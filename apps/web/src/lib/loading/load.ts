/** What is under way or went wrong while something is read. */
export type Reading =
  | {
      status: "loading";
    }
  | {
      status: "failed";
      error: unknown;
    };

/**
 * What there is of something that is read. A value can only be taken out after telling the cases
 * apart, and what is less than the whole has a type of its own, `Part`.
 */
export type Load<T, Part = never> =
  /** Nothing was asked for, such as in a dialog that is closed. */
  | {
      status: "idle";
    }
  /** Nothing is there yet, or nothing because it could not be read. */
  | Reading
  /** Some of it, or something that stands in for it, such as the answer to the last question. */
  | {
      status: "partial";
      value: Part;
      rest: Reading;
    }
  /**
   * All of it. With `refresh` it may have changed since: it is read again, or could not be, or
   * (`"due"`) nobody has asked yet. Null means that it is as it was last told to be.
   */
  | {
      status: "ready";
      value: T;
      refresh: Reading | { status: "due" } | null;
    };

/** Something that is read, for the components that stand for it until it is there. */
export interface Loadable<T = unknown, Part = unknown> {
  readonly state: Load<T, Part>;
  /** Reads it again. */
  retry(): void;
}

/** Whatever there is to show, even if it is old or not all: not for deciding what to change. */
export function shown<T, Part>(load: Load<T, Part>): T | Part | null {
  return load.status === "ready" || load.status === "partial" ? load.value : null;
}

/** All of it as it is now, or null. */
export function fresh<T>(load: Load<T, unknown>): T | null {
  return load.status === "ready" && load.refresh === null ? load.value : null;
}

/** Whether something is under way. */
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

/** How the last reading failed, or null, whether or not there is something to show. */
export function failureOf(load: Load<unknown, unknown>): { error: unknown } | null {
  const last =
    load.status === "partial" ? load.rest : load.status === "ready" ? load.refresh : load;
  return last?.status === "failed" ? last : null;
}

/** What stands in the place of something: itself, a placeholder, or that it could not be read. */
export type Appearance = "waiting" | "failed" | "outdated" | "shown";

/**
 * Decides how something appears where it is shown, for all components alike. `"outdated"` is shown
 * along with a note that it could not be read again.
 */
export function appearance(load: Load<unknown, unknown>): Appearance {
  switch (load.status) {
    // Whoever shows it is about to ask.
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
