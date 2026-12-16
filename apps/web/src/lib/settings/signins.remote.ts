import { dev } from "$app/env";
import { getRequestEvent, query } from "$app/server";
import { GrantSummarySchema, PasskeySummarySchema, SessionSummarySchema } from "@streamist/core";
import { z } from "zod";

import { scopeFromPath } from "#platform/scope";
import { proxyApiRequest } from "#platform/server";

const answer = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ ok: z.literal(true), data: z.object(shape) });

/**
 * Where the account is signed in, read with the page's own credentials so that the first render
 * already lists it, the browser asking first. Null where it cannot be read, as with fixtures; the
 * page then reads it itself.
 */
export const getSignins = query(async () => {
  if (dev && import.meta.env.VITE_USE_FIXTURES === "true") {
    return null;
  }
  const event = getRequestEvent();
  // Remote queries may not read `event.url`; the server hook records the page instead.
  const pageUrl = event.locals.pageUrl ?? event.url;
  const scope = scopeFromPath(pageUrl.pathname);
  if (!scope) {
    return null;
  }
  const read = async (path: string) => {
    const request = new Request(new URL(`${scope.prefix}/api${path}`, pageUrl), {
      headers: event.request.headers,
    });
    const response = await proxyApiRequest(request, new URL(request.url));
    return response.ok ? ((await response.json()) as unknown) : null;
  };
  try {
    const [sessions, grants, passkeys] = await Promise.all([
      read("/manage/account/sessions"),
      read("/manage/account/grants"),
      read("/manage/account/passkeys"),
    ]);
    return {
      sessions: answer({ sessions: z.array(SessionSummarySchema) }).parse(sessions).data.sessions,
      grants: answer({ grants: z.array(GrantSummarySchema) }).parse(grants).data.grants,
      passkeys: answer({ passkeys: z.array(PasskeySummarySchema) }).parse(passkeys).data.passkeys,
    };
  } catch {
    return null;
  }
});
