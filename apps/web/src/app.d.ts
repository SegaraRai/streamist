import type { Bootstrap } from "#lib/server/bootstrap.ts";

declare global {
  namespace App {
    interface Error {
      message: string;
    }

    interface Locals {
      /** Resolved lazily by `bootstrapFor`, at most once per request. */
      bootstrap?: Promise<Bootstrap | null>;
      /** Signed-in account locale for pages without a bootstrap payload; see `accountLocale`. */
      accountLocale?: Promise<import("@streamist/core/locale").Locale>;
      /** Effective page URL for this request, set by the server hook (see `pageUrlOf`). */
      pageUrl?: URL;
      /** Query string requesting the page-specific bootstrap subset, set by the server hook. */
      bootstrapQuery?: string;
    }
  }
}
