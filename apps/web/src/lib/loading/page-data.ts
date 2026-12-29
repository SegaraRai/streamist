import { isHydrated } from "#lib/ui/virtual/first-draw.ts";

/**
 * Has the server read what a page comes with. A page that is opened in the browser does not wait for
 * it, and gets null: it shows what is kept, or placeholders, and reads by itself.
 */
export function withPage<T>(read: () => Promise<T>): Promise<T> | null {
  return isHydrated() ? null : read();
}
