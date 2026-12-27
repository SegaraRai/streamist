import {
  PlayPageSchema,
  PlayPurgeResultSchema,
  type PlayPurgeRequest,
} from "@streamist/core/playback";
import { z } from "zod";

import { requestJson } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";

const success = <T extends z.ZodType>(schema: T) =>
  z.object({
    ok: z.literal(true),
    data: schema,
  });

/** Fetches a paginated slice of playback history for the active profile, newest first. */
export async function getPlays(client: ClientContext, cursor: string | null = null) {
  const query = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  return success(PlayPageSchema).parse(await requestJson(client, `/plays${query}`)).data;
}

/** Permanently deletes matching playback history entries and returns the count purged. */
export async function purgePlays(
  client: ClientContext,
  request: PlayPurgeRequest,
): Promise<number> {
  return success(PlayPurgeResultSchema).parse(
    await requestJson(client, "/plays/purge", {
      method: "POST",
      body: JSON.stringify(request),
    }),
  ).data.purged;
}
