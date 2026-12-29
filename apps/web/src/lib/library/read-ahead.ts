import type { LibraryView } from "@streamist/core/library-part";

import { linkedView } from "./collection-ref.ts";

/** The pointer passes over links on its way to another; it stays this long on one to be opened. */
const REST_MS = 60;

interface ReadAheadHost {
  /** The path within the app of one on the server. */
  route: (pathname: string) => string;
  read: (view: LibraryView) => void;
}

/**
 * Has the collection read that a link leads to while the pointer rests on it, so that its page
 * opens with its contents. Touches do not: most of them scroll. Returns what ends it.
 */
export function readLinksAhead({ route, read }: ReadAheadHost): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Element | null = null;

  const over = ({ target, pointerType }: PointerEvent) => {
    const link =
      pointerType !== "touch" && target instanceof Element
        ? target.closest<HTMLAnchorElement>("a[href]")
        : null;
    if (link === last) {
      return;
    }
    last = link;
    clearTimeout(timer);
    const view = link?.origin === location.origin ? linkedView(route(link.pathname)) : undefined;
    if (view) {
      timer = setTimeout(() => {
        read(view);
      }, REST_MS);
    }
  };

  document.addEventListener("pointerover", over, {
    passive: true,
  });
  return () => {
    clearTimeout(timer);
    document.removeEventListener("pointerover", over);
  };
}
