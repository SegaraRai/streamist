import { isHydrated } from "#lib/ui/virtual/first-draw.ts";

/**
 * Loads initial page data during SSR. Client-side navigations return null immediately so the page
 * can render cached data or placeholders and fetch on its own.
 */
export function withPage<T>(read: () => Promise<T>): Promise<T> | null {
  return isHydrated() ? null : read();
}
