import { query } from "$app/server";
import { PlayPageSchema } from "@streamist/core/playback";
import { z } from "zod";

import { pageApi } from "#lib/server/page-api.ts";

/**
 * The first page of the history, read with the page's own credentials so that the first render
 * already lists it. Null where it cannot be read; the page then reads it itself.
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
