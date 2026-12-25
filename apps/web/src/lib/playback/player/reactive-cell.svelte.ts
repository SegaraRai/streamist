import type { NewCell } from "@streamist/player";

/** Cells that components and effects follow. */
export const reactiveCell: NewCell = (initial) => {
  let current = $state.raw(initial);
  return {
    get value() {
      return current;
    },
    set value(next) {
      current = next;
    },
  };
};
