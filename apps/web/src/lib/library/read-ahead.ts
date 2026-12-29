import type { LibraryView } from "@streamist/core/library-part";

import { linkedView } from "./collection-ref.ts";

/** Hover delay (ms) before prefetching a link, to avoid triggering while the pointer passes over it. */
const REST_MS = 60;

interface ReadAheadHost {
  /** Extracts the app-relative path from an internal link href. */
  route: (pathname: string) => string;
  read: (view: LibraryView) => void;
}

/**
 * Prefetches the target collection when the pointer hovers over a link (ignoring touch events,
 * which are usually scrolls). Returns a cleanup function.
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
