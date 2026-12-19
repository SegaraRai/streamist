import type { Attachment } from "svelte/attachments";

type TouchMoveHandler = (event: TouchEvent & { currentTarget: HTMLElement }) => void;

/**
 * Listens to `touchmove` so that the handler may cancel it. Svelte registers `ontouchmove` as
 * passive, where `preventDefault` does nothing but warn.
 */
export function touchMove(handler: TouchMoveHandler): Attachment<HTMLElement> {
  return (node) => {
    const listener = (event: TouchEvent) => {
      handler(event as TouchEvent & { currentTarget: HTMLElement });
    };

    node.addEventListener("touchmove", listener, {
      passive: false,
    });
    return () => {
      node.removeEventListener("touchmove", listener);
    };
  };
}
