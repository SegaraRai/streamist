import type { Bootstrap } from "#lib/server/bootstrap.ts";

declare global {
  namespace App {
    interface Error {
      message: string;
    }

    interface Locals {
      /** Resolved lazily by `bootstrapFor`, at most once per request. */
      bootstrap?: Promise<Bootstrap | null>;
      /** The signed-in account's language, on pages that have no bootstrap; see `accountLocale`. */
      accountLocale?: Promise<import("@streamist/core/locale").Locale>;
      /** The page the request renders or serves; set by the server hook (see `pageUrlOf`). */
      pageUrl?: URL;
      /** The query that asks the bootstrap for what that page shows; set by the server hook. */
      bootstrapQuery?: string;
    }
  }
}
