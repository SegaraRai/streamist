import type { Track } from "@streamist/client";
import type { ContextTrack, CreditRole, PublicLibraryEntity } from "@streamist/core";

import { viewLibrary } from "#lib/library/library-view.ts";
import type { PlayerLibrary } from "#lib/playback/player/environment.ts";

import type { HostScope } from "../protocol.ts";
import type { HostBridge } from "./bridge.ts";

/** Whole tracks kept at hand: those around the current one, not the library. */
const KEPT_TRACKS = 200;

type Credit = readonly [artistId: string, role: CreditRole];

/** What orders the tracks of a library and finds an artist's, in few enough words to hold it all. */
interface LibraryLines {
  readonly tracks: readonly (readonly [
    id: string,
    albumId: string,
    discNumber: number | null,
    trackNumber: number | null,
    createdAt: string | null,
    credits: readonly Credit[],
  ])[];
  /** The primary artists of each album. */
  readonly albums: Readonly<Record<string, readonly string[]>>;
}

/**
 * The library as the host keeps it. The player holds only what orders the tracks, and looks up a
 * track when it gets to it: a large library would take more memory than a phone gives the app.
 */
export class HostLibrary implements PlayerLibrary {
  readonly #bridge: HostBridge;
  readonly #scope: HostScope;
  /** Null when what the host has is to be read, again. */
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

  /** Whether the host has the library, which it may still be reading after a sign-in. */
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
    // The one looked up last is forgotten last.
    this.#kept.set(id, track);
    if (this.#kept.size > KEPT_TRACKS) {
      this.#kept.delete(this.#kept.keys().next().value as string);
    }
    return track;
  }

  /** The host has a newer library. */
  changed(): void {
    this.#lines = null;
    this.#kept.clear();
  }
}
