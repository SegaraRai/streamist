import type { Context, MiddlewareHandler } from "hono";

import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { inBackground } from "../utils.ts";
import { libraryName } from "./accounts.ts";
import type { AppEnv } from "./principal.ts";

type BackgroundContext = Pick<Context<{ Bindings: Env }>, "env" | "executionCtx">;

/**
 * Tells the connected devices of an account to read again what they show of it besides the library,
 * such as its settings and sign-ins. Runs after the response, which it neither delays nor fails.
 */
export function announceAccount(context: BackgroundContext, userId: string): void {
  tellLibrary(context, userId, "account.announce_failed", (library) => library.announce("account"));
}

/**
 * Closes the playback connections opened with a sign-in that has ended, which would otherwise stay
 * open and keep controlling the account's playback. Runs after the response.
 */
export function closeConnections(
  context: BackgroundContext,
  userId: string,
  credential: string,
): void {
  tellLibrary(context, userId, "account.disconnect_failed", (library) =>
    library.closeConnections(credential),
  );
}

function tellLibrary(
  context: BackgroundContext,
  userId: string,
  failure: string,
  tell: (library: ReturnType<Env["LIBRARIES"]["getByName"]>) => Promise<unknown>,
): void {
  const { env } = context;
  inBackground(context, async () => {
    try {
      const name = await libraryName(env.ACCOUNTS, userId);
      if (name) {
        await tell(env.LIBRARIES.getByName(name));
      }
    } catch (error) {
      console.warn(
        structuredLog("warn", failure, {
          userId,
          ...diagnosticError(error),
        }),
      );
    }
  });
}

/** Middleware for requests that change the caller's account: announces it once they succeed. */
export const announcesAccount: MiddlewareHandler<AppEnv> = async (context, next) => {
  await next();
  if (context.res.ok) {
    announceAccount(context, context.var.principal.user.id);
  }
};
