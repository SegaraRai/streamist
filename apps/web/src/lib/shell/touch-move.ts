type TouchMoveHandler = (event: TouchEvent & { currentTarget: HTMLElement }) => void;

/**
 * Listens to `touchmove` so that the handler may cancel it. Svelte registers `ontouchmove` as
 * passive, where `preventDefault` does nothing but warn.
 */
export function touchMove(node: HTMLElement, handler: TouchMoveHandler) {
  let current = handler;
  const listener = (event: TouchEvent) => {
    current(event as TouchEvent & { currentTarget: HTMLElement });
  };
  node.addEventListener("touchmove", listener, { passive: false });
  return {
    update(next: TouchMoveHandler) {
      current = next;
    },
    destroy() {
      node.removeEventListener("touchmove", listener);
    },
  };
}
