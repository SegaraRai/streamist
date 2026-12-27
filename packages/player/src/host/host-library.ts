import type { Track } from "@streamist/client/library";
import { viewLibrary } from "@streamist/client/library-view";
import type { ContextTrack, CreditRole, PublicLibraryEntity } from "@streamist/core/library";

import type { PlayerLibrary } from "../environment.ts";
import type { HostBridge } from "./bridge.ts";
import type { HostScope } from "./protocol.ts";

/** Maximum number of full `Track` objects retained in the LRU cache. */
const KEPT_TRACKS = 200;

type Credit = readonly [artistId: string, role: CreditRole];

/** Compact representation of library track ordering and artist credits to minimize memory use. */
interface LibraryLines {
  readonly tracks: readonly (readonly [
    id: string,
    albumId: string,
    discNumber: number | null,
    trackNumber: number | null,
    createdAt: string | null,
    credits: readonly Credit[],
  ])[];
  /** Primary artist IDs for each album ID. */
  readonly albums: Readonly<Record<string, readonly string[]>>;
}

/**
 * Host-backed library view. Holds only compact sort/context metadata in memory and loads full
 * `Track` entities on demand with an LRU cache to stay within mobile memory limits.
 */
export class HostLibrary implements PlayerLibrary {
  readonly #bridge: HostBridge;
  readonly #scope: HostScope;
  /** Cached compact track list; null when invalidated and awaiting reload from the host. */
  #lines: ContextTrack[] | null = null;
  #ids: ReadonlySet<string> = new Set();
  #present = false;
  readonly #kept = new Map<string, Track | null>();

  constructor(bridge: HostBridge, scope: HostScope) {
    this.#bridge = bridge;
    this.#scope = scope;
  }

  get tracks(): readonly ContextTrack[] {
    if (!this.#lines) {
      const json = this.#bridge.libraryLines(this.#scope.account, this.#scope.profile);
      const { tracks, albums } = json
        ? (JSON.parse(json) as LibraryLines)
        : { tracks: [], albums: {} };
      this.#present = json !== null;
      this.#lines = tracks.map(([id, albumId, disc, number, createdAt, credits]) => ({
        id,
        albumId,
        discNumber: disc ?? undefined,
        trackNumber: number ?? undefined,
        createdAt: createdAt ?? undefined,
        credits: credits.map(([artistId, role]) => ({
          artistId,
          role,
        })),
        albumPrimaryArtistIds: albums[albumId],
      }));
      this.#ids = new Set(tracks.map(([id]) => id));
    }
    return this.#lines;
  }

  /** Returns whether the host has loaded the library (may still be syncing after sign-in). */
  get present(): boolean {
    return this.tracks.length > 0 || this.#present;
  }

  has(id: string): boolean {
    return this.tracks.length > 0 && this.#ids.has(id);
  }

  track(id: string): Track | null {
    let track = this.#kept.get(id);
    if (track === undefined) {
      const entities = JSON.parse(
        this.#bridge.trackEntities(this.#scope.account, this.#scope.profile, id),
      ) as PublicLibraryEntity[];
      track = viewLibrary(entities).tracks[0] ?? null;
    } else {
      this.#kept.delete(id);
    }
    // Refresh LRU order so the most recently accessed track is evicted last.
    this.#kept.set(id, track);
    if (this.#kept.size > KEPT_TRACKS) {
      this.#kept.delete(this.#kept.keys().next().value as string);
    }
    return track;
  }

  /** Invalidates cached library metadata and tracks after a host library update. */
  changed(): void {
    this.#lines = null;
    this.#kept.clear();
  }
}
