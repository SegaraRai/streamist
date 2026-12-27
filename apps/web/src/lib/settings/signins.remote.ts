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
 * Fetches active sessions, connected apps, passkeys, and library usage during SSR using the page's
 * credentials. Returns null on failure (e.g. in fixtures), letting the client fetch on mount.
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
