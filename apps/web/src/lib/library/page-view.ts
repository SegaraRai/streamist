import type { LibraryView } from "@streamist/core";

const LISTS: Record<string, LibraryView> = {
  "/": "home",
  "/albums": "albums",
  "/artists": "artists",
  "/playlists": "playlists",
  "/tracks": "tracks",
};

/** What the page at an application path shows of the library, which is all its server rendering reads. */
export function viewOfPage(pathname: string): LibraryView {
  const path = pathname.replace(/(?<=.)\/+$/u, "");
  const collection = /^\/(?:albums|artists|playlists)\/([0-9A-Za-z-]{1,64})(?:\/images)?$/u.exec(
    path,
  );
  return collection ? `collection:${collection[1]}` : (LISTS[path] ?? "none");
}
