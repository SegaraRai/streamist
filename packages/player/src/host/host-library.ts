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
    throw new Error(`The library answered with status ${String(response.status)}`);
  }
  return ((await response.json()) as { data: T }).data;
}

/**
 * The library as the host's player sees it. It asks as pages do, so that the host answers from this
 * device or, as long as the library is not here, has the server answer.
 */
export class HostLibrary extends FetchedTracks implements PlayerLibrary {
  /** Not held in memory; `fetcher` gets those that are played. */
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
        // Little, as phones give the player little memory, but one request for what the queue fetches
        // at once.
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
