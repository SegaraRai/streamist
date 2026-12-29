import type { ApiTransport } from "@streamist/client/api-transport";
import { viewLibrary } from "@streamist/client/library-view";
import type { PublicLibraryEntity } from "@streamist/core/library";
import { unpackIds } from "@streamist/core/playback";

import { plainCell } from "../cell.ts";
import type { PlayerLibrary } from "../environment.ts";
import { FetchedTracks } from "../fetched-tracks.ts";

async function read<T>(answer: Promise<Response>): Promise<T> {
  const response = await answer;
  if (!response.ok) {
    throw new Error(`Library request failed with status ${String(response.status)}`);
  }
  return ((await response.json()) as { data: T }).data;
}

/**
 * Library adapter for the host player. Issues the same API requests as web pages so the host
 * serves them from local storage when synced, or proxies them to the server otherwise.
 */
export class HostLibrary extends FetchedTracks implements PlayerLibrary {
  /** Empty because tracks are not held in memory; `fetcher` loads played tracks on demand. */
  readonly tracks = [];
  readonly fetcher = this;

  constructor(api: ApiTransport) {
    super(
      {
        tracks: async (ids) => {
          const { entities } = await read<{ entities: PublicLibraryEntity[] }>(
            api.request("/library/entities", {
              method: "POST",
              headers: {
                "content-type": "application/json",
              },
              body: JSON.stringify({
                ids,
                names: true,
              }),
            }),
          );
          return viewLibrary(entities).tracks;
        },
        ids: async (request) => {
          const parameters = new URLSearchParams(Object.entries(request) as [string, string][]);
          const { startedAt, ids } = await read<{ startedAt: string; ids: string }>(
            api.request(`/library/track-ids?${String(parameters)}`),
          );
          return {
            startedAt,
            ids: unpackIds(ids),
          };
        },
      },
      {
        // Keep cache small for mobile memory limits while fitting a single queue prefetch batch in one request.
        step: 100,
        kept: 200,
        cell: plainCell,
        map: () => new Map(),
        untrack: (value) => value(),
      },
    );
  }

  has(id: string): boolean {
    return !this.misses(id);
  }
}
