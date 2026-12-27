import type { NewCell } from "@streamist/player";

/** Svelte `$state.raw`-backed cell factory for `@streamist/player`. */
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
