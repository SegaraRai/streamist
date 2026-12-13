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

    interface Platform {
      env: {
        API?: {
          fetch(request: Request): Promise<Response>;
        };
        API_ORIGIN?: string;
        WEB_RELEASE_ID?: string;
      };
    }
  }
}

export type AppPlatform = App.Platform;
