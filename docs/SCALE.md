# Large libraries

The goal is that a library of 100,000 tracks works normally on computers and phones. This document
holds the design and the order of the work; remove it once the last measurements are made, moving what
is still worth knowing to [ARCHITECTURE.md](ARCHITECTURE.md) and [DECISIONS.md](DECISIONS.md).

## Why it did not work

Much of Streamist read or sent the whole library at once. Measured with synthetic libraries on a
computer (`vp run @streamist/api#scale`):

| Tracks                              | 10,000 | 100,000 | 1,000,000 | Limit                 |
| ----------------------------------- | ------ | ------- | --------- | --------------------- |
| Library database                    | 131 MB | 1.3 GB  | 13.2 GB   | 10 GB                 |
| Whole library in one sync           | 21 MB  | 215 MB  | 2.2 GB    | 32 MiB per RPC        |
| Whole library in memory             | 31 MB  | 328 MB  | 3.3 GB    | 128 MB per isolate    |
| Index from which a page is selected | 9 MB   | 94 MB   | 970 MB    | 128 MB per isolate    |
| Sync after one edit                 | 0.45 s | 4.8 s   | 83 s      | 30 s CPU, up to 5 min |
| 500 tracks read by ID               | 27 ms  | 35 ms   | 128 ms    |                       |

A whole sync passed its limit at about 16,000 tracks. SQLite itself is far from its limits: one
Durable Object holds about 760,000 tracks, and queries over 100,000 take a fraction of a second. So
the work was to stop holding the library in memory, not to split its database.

## Design

**Pages fetch only what they display.** Each page requests its view (`library-part`), including
additional pages of long lists, and retains nothing else. The data source varies by client:

| Client           | Served by                                                      |
| ---------------- | -------------------------------------------------------------- |
| Browser, online  | The Library Durable Object                                     |
| Browser, offline | Locally saved tracks with their albums, artists, and playlists |
| Native apps      | The native host, from its local SQLite replica of the library  |

- A browser never mixes the two: online it queries the server; offline it reads locally saved
  tracks.
- Browsers do not support offline editing. Their command queue only buffers mutations until the
  server responds. Native apps retain offline editing.
- In-browser SQLite is not needed. It could later serve the same requests if server latency proves
  too high.

**Unified synchronization.** A table records each public entity's latest revision and deletion flag.
Replicas pull rows after their cursor in batches of a few hundred until caught up.
Initial sync, incremental updates, and deletions use the same mechanism; any entity modified
mid-sync reappears on a later page. Two details require care:

- Changes to a file, image, rendition, or analysis must mark every public entity that references it.
- Managed profile rules change visibility without modifying entities, so managed-profile replicas
  also reconcile their visible ID sets.

**Selections run in SQL.** Tracks are listed by album, disc and number, and albums by creation, which
indexes cover. Artists and playlists are ordered by `compareNames`, which needs a stored sort key.
Profile rules become a condition of the query.

**Search narrows down in SQL first.** Folded texts are stored with the library. SQL finds the
documents that contain every word, and the existing matcher ranks those, which gave the same results
as matching everything. Readings of kanji cannot be found that way and are matched once per distinct
text; in QuickJS that took 1.3 s for 100,000 tracks, so the native host gets a matcher in Rust.

**Playback queues are not sent in full.** Queue ordering for library-wide playback is resolved where
the library resides (the server or native host), and clients receive only a window of entries around
the current track.

## Stages

Each stage can be released on its own.

1. **Operations.** Done. The integrity check compares each page of the bucket's listing with the same
   range of keys in the database. Compressed backups are staged in the database and streamed out,
   and restores already consume their input as a stream. With 100,000 tracks, each ran within a
   100 MB heap. A backup is still read in a single turn so writes cannot interleave across tables:
   that took 11 s locally, during which the Library Durable Object cannot serve requests, and must
   stay below Cloudflare's 30 s CPU limit. Check this on Cloudflare in the next stage.
2. **Synchronization.** Done, but for measuring it on Cloudflare. Triggers populate `entity_changes`
   (`changes-schema.ts`), and the query sandbox replica syncs from it in batches of 500 entities
   (`changes.ts`). With 100,000 tracks, the replica applies a single edit in 3 ms instead of 4.8 s.
   Managed-profile visibility is evaluated in SQL (`scope.ts`).
3. **Reads on the server.** Done, but for measuring it on Cloudflare. Profile visibility is
   expressed as a SQL predicate (`scope.ts`) applied to queries for pages, playback contexts
   (`parts.ts`), search (`search.ts`), media authorization, and playback history. Folded search text
   and name sort keys are stored in `library_texts`, which syncs lazily from `entity_changes` on
   read (`texts.ts`). The agent tools and
   the CLI read entities by ID, search and match on the server (`contents.ts`). With 100,000 tracks a
   page takes about 10 ms, a search 0.1 to 0.3 s, and one by reading 1.1 s.
4. **Pages.** Done, but for measuring them on Cloudflare. In online browsers, pages and dialogs
   fetch only the data they display from the server. Tested on a phone in December 2026, the request
   latency is acceptable. Lists paginate `/library/list` in chunks of 96 items as needed for the
   viewport (`remote-list.svelte.ts`). Home and collection pages fetch `/library/part` with all
   tracks in the collection (`remote-view.svelte.ts`) and apply optimistic updates before edits are
   sent. Pickers run search queries on the server. The player fetches track order from
   `/library/track-ids` (16 bytes per track) and fetches track metadata shortly before playback
   (`remote-tracks.svelte.ts`), so playback no longer waits for the library to load.
   Each request maps to a single cached entry (`loading/answer.svelte.ts`) stored in a shared cache
   (`loading/answers.svelte.ts`): SSR bootstrap data seeds the cache, link hover prefetches into it,
   and active entries revalidate when the library changes.
   Components read data via `use-library.svelte.ts`, `use-search.svelte.ts`, and
   `collection-page.svelte.ts`. They query `LibraryState`, which delegates to a `LibraryReader`
   (`ServerLibrary` online, or `DeviceLibrary` for locally saved tracks offline) transparently to
   pages.
   Browsers no longer load the full library. Offline, they display saved tracks and their related
   metadata (`saved-library.svelte.ts`), refreshed at most once per minute during library changes.
   Profile visibility previews during rule editing are computed on the server
   (`visibility-preview.ts`), taking 0.4 s with 100,000 tracks.
5. **Native apps.** Done, but for measuring the first copy from Cloudflare. The host serves
   `ServerLibrary` requests from its local SQLite replica (both online and offline), so native apps
   render pages identically to browsers. `crates/search` folds, ranks, and sorts names in Rust
   identically to `packages/core/src/search`, sharing the same tables and test cases.
   `crates/library` maintains and queries the replica, and its results are tested for parity against
   `packages/core`. The replica syncs from `/library/changes` in batches of 2,000 entities
   (`offline/sync.rs`). The native host's player fetches tracks through the same interface as pages.

   Measured with 100,000 tracks on a Pixel 10a (`crates/library/examples/measure.rs`): initial sync
   takes 7.5 s and 303 MB, a list page takes 7–14 ms, a search takes 18–365 ms, and applying a
   single edit takes under 20 ms.

6. **Removal.** Done. The server no longer has `/library/sync`, `/library/snapshot` and `/bootstrap`
   without a view, nor `sync_events` and the caches behind them. Native apps from before stage 5
   depend on these endpoints and must be updated before or right after the server.

What is left is to measure a large library on Cloudflare: a page, a first copy and a backup.
