import { style } from "stillwind/svelte";
import type { Attachment } from "svelte/attachments";

/** Touch screens, where a row is too small a target to aim at one part of. */
const TOUCH = style.media("touch");

/** What a tap inside a row means by itself, rather than the row. */
const OWN_ACTION = 'a,button,input,select,textarea,label,summary,dialog,[popover],[role="menu"]';

/**
 * On a touch screen, a tap anywhere in a row that is not on a link, button or menu of its own
 * plays the row's track. A pointer aims at the title instead.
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
