/** Reactive state container whose value is replaced rather than mutated in place. */
export interface Cell<Value> {
  value: Value;
}

/**
 * Factory for player state cells. UI layers supply framework-reactive cells; the player core
 * remains framework-agnostic.
 */
export type NewCell = <Value>(initial: Value) => Cell<Value>;

/** Non-reactive cell factory for headless environments and tests. */
export const plainCell: NewCell = (value) => ({ value });
