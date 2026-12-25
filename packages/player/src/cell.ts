/** Holds one value of the player's state, which is replaced and never changed in place. */
export interface Cell<Value> {
  value: Value;
}

/**
 * Makes the cells of a player. Where its state is shown, they are what the page's framework
 * follows; the player itself does not know of any.
 */
export type NewCell = <Value>(initial: Value) => Cell<Value>;

/** Cells that nothing follows. */
export const plainCell: NewCell = (value) => ({ value });
