import { query } from "$app/server";
import { TrashListSchema } from "@streamist/core/maintenance";
import { z } from "zod";

import { pageApi } from "#lib/server/page-api.ts";

/**
 * Fetches trash entries during SSR using the page's credentials. Returns null on failure so the
 * client can fetch them after hydration.
 */
export const getTrashOverview = query(async () => {
  const read = pageApi();
  if (!read) {
    return null;
  }
  try {
    const answer = z
      .object({ ok: z.literal(true), data: TrashListSchema })
      .parse(await read("/manage/library/trash"));
    return {
      entries: answer.data.entries,
      /** Timestamp used to compute remaining retention days consistently between SSR and hydration. */
      readAt: Date.now(),
    };
  } catch {
    return null;
  }
});
