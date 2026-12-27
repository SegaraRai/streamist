import { query } from "$app/server";
import { PlayPageSchema } from "@streamist/core/playback";
import { z } from "zod";

import { pageApi } from "#lib/server/page-api.ts";

/**
 * Fetches the first page of playback history during SSR using the page's credentials.
 * Returns null on failure so the client can fetch it after hydration.
 */
export const getHistoryOverview = query(async () => {
  const read = pageApi();
  if (!read) {
    return null;
  }
  try {
    return z.object({ ok: z.literal(true), data: PlayPageSchema }).parse(await read("/plays")).data;
  } catch {
    return null;
  }
});
