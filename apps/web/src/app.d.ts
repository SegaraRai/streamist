import type { Bootstrap } from "#lib/server/bootstrap.ts";

declare global {
  namespace App {
    interface Error {
      message: string;
    }

    interface Locals {
      /** Resolved lazily by `bootstrapFor`, at most once per request. */
      bootstrap?: Promise<Bootstrap | null>;
    }
  }
}
