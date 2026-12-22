import { PART_QUERY_LENGTH, type LibraryView } from "@streamist/core";

const LISTS: Record<string, LibraryView> = {
  "/": "home",
  "/albums": "albums",
  "/artists": "artists",
  "/now-playing": "now-playing",
  "/playlists": "playlists",
  "/search": "search",
  "/settings": "settings",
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

/** The query of the bootstrap that has what a page shows, at an application path and its query. */
export function bootstrapQuery(pathname: string, search: URLSearchParams): URLSearchParams {
  const view = viewOfPage(pathname);
  const query = new URLSearchParams({ view });
  const searched = view === "search" ? search.get("q") : null;
  // The page itself searches for more than the server does, once the whole library is there.
  if (searched && searched.length <= PART_QUERY_LENGTH) {
    query.set("q", searched);
  }
  return query;
}
