import { query } from "$app/server";
import { TrashListSchema } from "@streamist/core/maintenance";
import { z } from "zod";

import { pageApi } from "#lib/server/page-api.ts";

/**
 * What is in the trash, read with the page's own credentials so that the first render already
 * lists it. Null where it cannot be read; the page then reads it itself.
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
      /** The time that days left are counted from, the same on the server and in the browser. */
      readAt: Date.now(),
    };
  } catch {
    return null;
  }
});
