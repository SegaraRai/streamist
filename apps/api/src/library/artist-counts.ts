import { PERFORMING_CREDIT_ROLES } from "@streamist/core/library";

import countArtistTracks from "./queries/seen/count-artist-tracks.sql";
import type { LibraryScope } from "./scope.ts";
import { currentRevision } from "./store.ts";

/** Tracks that an artist performs, and those that credit them in any role. */
export interface ArtistTracks {
  performed: number;
  credited: number;
}

const NONE: ArtistTracks = {
  performed: 0,
  credited: 0,
};

const PERFORMING_ROLES_JSON = JSON.stringify([...PERFORMING_CREDIT_ROLES]);

/**
 * Caches per-artist track counts until the library or profile visibility rules change. Most pages
 * reference artists, and counting tracks for prolific artists is expensive.
 */
export class ArtistCounts {
  #revision: number | null = null;
  readonly #profiles = new Map<
    string,
    {
      policyRevision: number;
      counts: Map<string, ArtistTracks>;
    }
  >();

  /** Counts tracks visible to the profile for the given artists. */
  read(scope: LibraryScope, artistIds: readonly string[]): Map<string, ArtistTracks> {
    const counts = this.#countsOf(scope);
    const missing = artistIds.filter((id) => !counts.has(id));
    if (missing.length > 0) {
      const counted = new Map(
        countArtistTracks
          .runSync(scope.lib.sql, {
            profileId: scope.profile.id,
            idsJson: JSON.stringify(missing),
            performingRolesJson: PERFORMING_ROLES_JSON,
          })
          .map(({ id, performed, credited }) => [
            id,
            {
              performed,
              credited,
            },
          ]),
      );
      for (const id of missing) {
        counts.set(id, counted.get(id) ?? NONE);
      }
    }
    return new Map(artistIds.map((id) => [id, counts.get(id)!]));
  }

  #countsOf({ lib, profile: { id, policyRevision } }: LibraryScope): Map<string, ArtistTracks> {
    const revision = currentRevision(lib);
    if (revision !== this.#revision) {
      this.#revision = revision;
      this.#profiles.clear();
    }
    const known = this.#profiles.get(id);
    if (known?.policyRevision === policyRevision) {
      return known.counts;
    }
    const counts = new Map<string, ArtistTracks>();
    this.#profiles.set(id, {
      policyRevision,
      counts,
    });
    return counts;
  }
}
