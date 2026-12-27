import type { Attachment } from "svelte/attachments";

type TouchMoveHandler = (event: TouchEvent & { currentTarget: HTMLElement }) => void;

/**
 * Attaches a non-passive `touchmove` listener so the handler can call `preventDefault()`.
 * Svelte's `ontouchmove` attribute registers a passive listener where `preventDefault()` is ignored.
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
