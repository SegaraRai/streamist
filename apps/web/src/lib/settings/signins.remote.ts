import { query } from "$app/server";
import {
  GrantSummarySchema,
  PasskeySummarySchema,
  SessionSummarySchema,
} from "@streamist/core/account";
import { LibraryUsageSchema } from "@streamist/core/maintenance";
import { z } from "zod";

import { pageApi } from "#lib/server/page-api.ts";

const answer = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ ok: z.literal(true), data: z.object(shape) });

/**
 * Where the account is signed in and what its library stores, read with the page's own credentials so that the first render
 * already lists it, the browser asking first. Null where it cannot be read, as with fixtures; the
 * page then reads it itself.
 */
export const getSignins = query(async () => {
  const read = pageApi();
  if (!read) {
    return null;
  }
  try {
    const [sessions, grants, passkeys, usage] = await Promise.all([
      read("/manage/account/sessions"),
      read("/manage/account/grants"),
      read("/manage/account/passkeys"),
      read("/manage/library/usage"),
    ]);
    return {
      sessions: answer({
        sessions: z.array(SessionSummarySchema),
      }).parse(sessions).data.sessions,
      grants: answer({
        grants: z.array(GrantSummarySchema),
      }).parse(grants).data.grants,
      passkeys: answer({
        passkeys: z.array(PasskeySummarySchema),
      }).parse(passkeys).data.passkeys,
      usage: z
        .object({
          ok: z.literal(true),
          data: LibraryUsageSchema,
        })
        .safeParse(usage).data?.data,
    };
  } catch {
    return null;
  }
});
