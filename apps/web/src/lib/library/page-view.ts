import type { RouteId } from "$app/types";
import { SEARCH_QUERY_MAX_LENGTH } from "@streamist/core/library";
import { LibraryViewSchema, type LibraryView } from "@streamist/core/library-part";

import { pageOrder, type PageOrders } from "./list-order.ts";

/** Route IDs for authenticated app pages. */
type AppRouteId = Extract<RouteId, "/(app)" | `/(app)/${string}`>;

/** Minimal request metadata describing the current route; remote queries have `route.id === null`. */
export interface PageRequest {
  route: {
    id: string | null;
  };
  params: Partial<Record<string, string>>;
}

/**
 * Maps each app route to the library view needed for SSR. `"collection"` resolves to
 * `collection:<id>` using the route's `id` parameter.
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

/** Resolves the `LibraryView` for a page request, returning `"none"` for invalid IDs or non-app routes. */
export function viewOfPage({ route, params }: PageRequest): LibraryView {
  const view = isAppRoute(route.id) ? PAGE_VIEWS[route.id] : "none";
  return view === "collection"
    ? (LibraryViewSchema.safeParse(`collection:${params.id ?? ""}`).data ?? "none")
    : view;
}

/**
 * Builds the bootstrap endpoint query parameters (`view`, with `q` or `order` where the page has
 * them) for a page request.
 */
export function bootstrapQuery(
  page: PageRequest,
  search: URLSearchParams,
  orders: PageOrders,
): URLSearchParams {
  const view = viewOfPage(page);
  const query = new URLSearchParams({ view });
  const searched = view === "search" ? search.get("q") : null;
  // Enforce the server query length limit for SSR; the client handles longer queries once loaded.
  if (searched && searched.length <= SEARCH_QUERY_MAX_LENGTH) {
    query.set("q", searched);
  }
  const order =
    view === "albums"
      ? pageOrder("album", orders)
      : view === "playlists"
        ? pageOrder("playlist", orders)
        : undefined;
  if (order) {
    query.set("order", order);
  }
  return query;
}
