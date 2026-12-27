import { style } from "stillwind/svelte";
import type { Attachment } from "svelte/attachments";

/** Media query targeting touch devices where track rows act as full-row play targets. */
const TOUCH = style.media("touch");

/** Selector for interactive descendants that handle their own tap actions instead of playing the row. */
const OWN_ACTION = 'a,button,input,select,textarea,label,summary,dialog,[popover],[role="menu"]';

/**
 * On touch screens, triggers `play` when tapping anywhere in a row outside nested links, buttons,
 * or menus. On pointer devices, clicking the title or play button handles playback instead.
 */
export function tapToPlay(play: () => void): Attachment<HTMLElement> {
  return (row) => {
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || !matchMedia(TOUCH).matches) {
        return;
      }
      const own = event.target instanceof Element ? event.target.closest(OWN_ACTION) : null;
      if (own && own !== row && row.contains(own)) {
        return;
      }
      play();
    };
    row.addEventListener("click", click);
    return () => {
      row.removeEventListener("click", click);
    };
  };
}
