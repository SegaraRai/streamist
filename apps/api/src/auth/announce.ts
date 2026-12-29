import type { Context, MiddlewareHandler } from "hono";

import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { inBackground } from "../utils.ts";
import { libraryName } from "./accounts.ts";
import type { AppEnv } from "./principal.ts";

/**
 * Tells the connected devices of an account to read again what they show of it besides the library,
 * such as its settings and sign-ins. Runs after the response, which it neither delays nor fails.
 */
export function announceAccount(
  context: Pick<Context<{ Bindings: Env }>, "env" | "executionCtx">,
  userId: string,
): void {
  const { env } = context;
  inBackground(context, async () => {
    try {
      const name = await libraryName(env.ACCOUNTS, userId);
      if (name) {
        await env.LIBRARIES.getByName(name).announce("account");
      }
    } catch (error) {
      console.warn(
        structuredLog("warn", "account.announce_failed", {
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
