import type { RouteId } from "$app/types";
import { SEARCH_QUERY_MAX_LENGTH } from "@streamist/core/library";
import { LibraryViewSchema, type LibraryView } from "@streamist/core/library-part";

/** The routes of signed-in pages. */
type AppRouteId = Extract<RouteId, "/(app)" | `/(app)/${string}`>;

/** What a request says about its page; a remote query's has no route. */
export interface PageRequest {
  route: {
    id: string | null;
  };
  params: Partial<Record<string, string>>;
}

/**
 * What each page shows of the library, which is all its server rendering reads. `collection` is
 * the album, artist or playlist that the page's `id` names.
 */
const PAGE_VIEWS: Record<AppRouteId, LibraryView | "collection"> = {
  "/(app)": "home",
  "/(app)/albums": "albums",
  "/(app)/albums/[id]": "collection",
  "/(app)/albums/[id]/files": "collection",
  "/(app)/artists": "artists",
  "/(app)/artists/[id]": "collection",
  "/(app)/artists/[id]/images": "collection",
  "/(app)/history": "none",
  "/(app)/instance": "none",
  "/(app)/now-playing": "now-playing",
  "/(app)/playlists": "playlists",
  "/(app)/playlists/[id]": "collection",
  "/(app)/playlists/[id]/images": "collection",
  "/(app)/profiles": "none",
  "/(app)/search": "search",
  "/(app)/settings": "settings",
  "/(app)/settings/licenses": "none",
  "/(app)/tracks": "tracks",
  "/(app)/trash": "none",
  "/(app)/upload": "none",
};

const isAppRoute = (id: string | null): id is AppRouteId =>
  id !== null && Object.hasOwn(PAGE_VIEWS, id);

/** What the page of a request shows of the library; `none` for an ID that cannot be one. */
export function viewOfPage({ route, params }: PageRequest): LibraryView {
  const view = isAppRoute(route.id) ? PAGE_VIEWS[route.id] : "none";
  return view === "collection"
    ? (LibraryViewSchema.safeParse(`collection:${params.id ?? ""}`).data ?? "none")
    : view;
}

/** The query of the bootstrap that has what a page shows, from its request and its own query. */
export function bootstrapQuery(page: PageRequest, search: URLSearchParams): URLSearchParams {
  const view = viewOfPage(page);
  const query = new URLSearchParams({ view });
  const searched = view === "search" ? search.get("q") : null;
  // The page itself searches for more than the server does, once the whole library is there.
  if (searched && searched.length <= SEARCH_QUERY_MAX_LENGTH) {
    query.set("q", searched);
  }
  return query;
}
