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

/** A page of what the profile played, the latest first. */
export async function getPlays(client: ClientContext, cursor: string | null = null) {
  const query = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  return success(PlayPageSchema).parse(await requestJson(client, `/plays${query}`)).data;
}

/** Erases a part of the history for good, and answers how many records it held. */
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
