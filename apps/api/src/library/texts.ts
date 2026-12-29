import { collectionSearchTexts, releaseYear, trackSearchTexts } from "@streamist/core/library";
import type { ArtistCredit } from "@streamist/core/library";
import { foldText, lettersOf } from "@streamist/core/search";
import { nameSortKey } from "@streamist/core/text";

import type { LibraryDurableObject } from "./durable-object.ts";
import getLatestChange from "./queries/changes/get-latest-change.sql";
import listChanges from "./queries/changes/list-changes.sql";
import deleteText from "./queries/texts/delete-text.sql";
import deleteTexts from "./queries/texts/delete-texts.sql";
import getTextsState from "./queries/texts/get-texts-state.sql";
import listAlbumsToWrite from "./queries/texts/list-albums-to-write.sql";
import listArtistsToWrite from "./queries/texts/list-artists-to-write.sql";
import listNamedArtists from "./queries/texts/list-named-artists.sql";
import listPlaylistsToWrite from "./queries/texts/list-playlists-to-write.sql";
import listTextsToRenew from "./queries/texts/list-texts-to-renew.sql";
import listTracksToWrite from "./queries/texts/list-tracks-to-write.sql";
import updateTextsState from "./queries/texts/update-texts-state.sql";
import upsertText from "./queries/texts/upsert-text.sql";

/** Bump when `foldText`, `nameSortKey`, or indexed search fields change to trigger a full rebuild. */
const TEXTS_VERSION = 1;

/** Batch size for writing entity search texts. */
const STEP = 1_000;

/** Characters for which `searchReadings` can generate readings. */
const READABLE = /\p{Script=Han}/u;

interface NamedArtist {
  name: string;
  sort_name: string | null;
  aliases: readonly string[];
}

/** Writes the texts of entities, folding each distinct text once. */
class TextWriter {
  readonly #lib: LibraryDurableObject;
  readonly #folded = new Map<string, string>();
  readonly #artists = new Map<string, NamedArtist>();

  constructor(lib: LibraryDurableObject) {
    this.#lib = lib;
  }

  #fold(text: string): string {
    let folded = this.#folded.get(text);
    if (folded === undefined) {
      // One line per text.
      folded = foldText(text).replaceAll(/[\r\n]+/gu, " ");
      this.#folded.set(text, folded);
    }
    return folded;
  }

  #put(id: string, type: string, sortName: string | null, texts: readonly string[]): void {
    const folded = texts.map((text) => this.#fold(text));
    const letters = folded.map(lettersOf).join("\n");
    upsertText.runSync(this.#lib.sql, {
      id,
      type,
      sortKey: sortName === null ? null : nameSortKey(sortName),
      folded: folded.join("\n"),
      letters,
      readable: READABLE.test(letters) ? 1 : 0,
    });
  }

  #credits(lists: readonly (readonly ArtistCredit[])[]) {
    const unknown = new Set(
      lists.flatMap((credits) =>
        credits.flatMap(({ artistId }) => (this.#artists.has(artistId) ? [] : [artistId])),
      ),
    );
    if (unknown.size > 0) {
      for (const { id, ...artist } of listNamedArtists.runSync(this.#lib.sql, {
        idsJson: JSON.stringify([...unknown]),
      })) {
        this.#artists.set(id, {
          ...artist,
          aliases: JSON.parse(artist.aliases_json) as string[],
        });
      }
    }
    return lists.map((credits) =>
      credits.map((credit) => {
        const artist = this.#artists.get(credit.artistId);
        return {
          ...credit,
          artistName: artist?.name ?? credit.artistId,
          sortName: artist?.sort_name,
          aliases: artist?.aliases,
        };
      }),
    );
  }

  write(ids: readonly string[]): void {
    const idsJson = JSON.stringify(ids);
    const { sql } = this.#lib;
    for (const {
      id,
      name,
      sort_name: sortName,
      aliases_json: aliases,
    } of listArtistsToWrite.runSync(sql, {
      idsJson,
    })) {
      this.#put(
        id,
        "artist",
        sortName ?? name,
        collectionSearchTexts({
          title: name,
          sortName,
          aliases: JSON.parse(aliases) as string[],
        }),
      );
    }
    for (const { id, title } of listPlaylistsToWrite.runSync(sql, {
      idsJson,
    })) {
      this.#put(
        id,
        "playlist",
        title,
        collectionSearchTexts({
          title,
        }),
      );
    }
    const creditsOf = (json: string) => JSON.parse(json) as ArtistCredit[];
    const albums = listAlbumsToWrite.runSync(sql, {
      idsJson,
    });
    const albumCredits = this.#credits(albums.map((album) => creditsOf(album.credits_json)));
    for (const [index, album] of albums.entries()) {
      this.#put(
        album.id,
        "album",
        null,
        collectionSearchTexts({
          title: album.title,
          sortTitle: album.sort_title,
          year: releaseYear(
            album.release_date === null
              ? null
              : {
                  value: album.release_date,
                  precision: "day",
                },
          ),
          credits: albumCredits[index],
        }),
      );
    }
    const tracks = listTracksToWrite.runSync(sql, {
      idsJson,
    });
    const trackCredits = this.#credits(tracks.map((track) => creditsOf(track.credits_json)));
    for (const [index, track] of tracks.entries()) {
      this.#put(
        track.id,
        "track",
        null,
        trackSearchTexts({
          title: track.title,
          sortTitle: track.sort_title,
          album: track.album_title,
          credits: trackCredits[index],
        }),
      );
    }
  }
}

/**
 * Updates `library_texts` with folded search text and sort keys for artists and playlists. Because
 * both are computed in JavaScript rather than SQL triggers, readers call this first. Tracks
 * incremental updates via `entity_changes`; modifying an artist or album also refreshes dependent
 * entities that index its name.
 */
export function refreshTexts(lib: LibraryDurableObject): void {
  const state = getTextsState.runSync(lib.sql);
  const { seq: latest } = getLatestChange.runSync(lib.sql);
  const current = state?.version === TEXTS_VERSION;
  if (current && state.cursor === latest) {
    return;
  }
  lib.ctx.storage.transactionSync(() => {
    if (!current) {
      deleteTexts.runSync(lib.sql);
    }
    let cursor = current ? state.cursor : 0;
    const writer = new TextWriter(lib);
    while (cursor < latest) {
      const changes = listChanges.runSync(lib.sql, {
        after: cursor,
        limit: STEP,
      });
      for (const { id, deleted } of changes) {
        if (deleted) {
          deleteText.runSync(lib.sql, { id });
        }
      }
      const live = changes.flatMap(({ id, deleted }) => (deleted ? [] : [id]));
      const ids = current
        ? listTextsToRenew
            .runSync(lib.sql, {
              idsJson: JSON.stringify(live),
            })
            .map(({ id }) => id)
        : live;
      for (let start = 0; start < ids.length; start += STEP) {
        writer.write(ids.slice(start, start + STEP));
      }
      cursor = changes.at(-1)?.seq ?? latest;
    }
    updateTextsState.runSync(lib.sql, {
      version: TEXTS_VERSION,
      cursor: latest,
    });
  });
}
