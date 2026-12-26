import type { ApiTransport } from "@streamist/client/api-transport";
import type { Play } from "@streamist/core/playback";

/** Sends plays; tells whether the server is done with them, taken or refused for good. */
export async function postPlays(api: ApiTransport, plays: readonly Play[]): Promise<boolean> {
  const response = await api.request("/plays", {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({
      plays,
    }),
  });
  if (response.ok) {
    return true;
  }
  if (response.status !== 400) {
    return false;
  }
  if (plays.length === 1) {
    // It will never be accepted, and must not hold up the others.
    return true;
  }
  const half = Math.ceil(plays.length / 2);
  return (await postPlays(api, plays.slice(0, half))) && (await postPlays(api, plays.slice(half)));
}
