# Large libraries

The goal is that a library of 100,000 tracks works normally on computers and phones. This document
holds the design and the order of the work; remove it when the work is done, moving what is still
worth knowing to [ARCHITECTURE.md](ARCHITECTURE.md) and [DECISIONS.md](DECISIONS.md).

## Why it does not work yet

Much of Streamist reads or sends the whole library at once. Measured with synthetic libraries on a
computer (`vp run @streamist/api#scale`):

| Tracks                              | 10,000 | 100,000 | 1,000,000 | Limit                 |
| ----------------------------------- | ------ | ------- | --------- | --------------------- |
| Library database                    | 131 MB | 1.3 GB  | 13.2 GB   | 10 GB                 |
| Whole library in one sync           | 21 MB  | 215 MB  | 2.2 GB    | 32 MiB per RPC        |
| Whole library in memory             | 31 MB  | 328 MB  | 3.3 GB    | 128 MB per isolate    |
| Index from which a page is selected | 9 MB   | 94 MB   | 970 MB    | 128 MB per isolate    |
| Sync after one edit                 | 0.45 s | 4.8 s   | 83 s      | 30 s CPU, up to 5 min |
| 500 tracks read by ID               | 27 ms  | 35 ms   | 128 ms    |                       |

A whole sync passes its limit at about 16,000 tracks. SQLite itself is far from its limits: one
Durable Object holds about 760,000 tracks, and queries over 100,000 take a fraction of a second. So
the work is to stop holding the library in memory, not to split its database.

## Design

**Pages ask for what they show.** A page requests its view (`library-part`), including further
stretches of long lists, and holds nothing else. Who answers differs:

| Client           | Answered by                                                          |
| ---------------- | -------------------------------------------------------------------- |
| Browser, online  | The Library Durable Object                                           |
| Browser, offline | The tracks saved on the device, with their albums, artists and lists |
| Native apps      | The host, from its SQLite copy of the whole library                  |

- A browser never mixes the two: online it asks the server, offline it shows what was saved.
- Browsers do not edit offline. Their queue of commands only spans the moment until the server
  answers. The apps keep offline editing for now; how, is decided with stage 5.
- SQLite in the browser is not needed. It could later answer the same requests if waiting for the
  server proves too slow.

**One way to synchronize.** A table holds, for every public entity, the revision that last changed it
and whether it is deleted. A copy reads the rows after its position, some hundreds at a time, until
none are left. The first copy, later changes and deletions are the same operation, and an entity that
changes meanwhile comes again on a later page. Two things need care:

- A change to a file, an image, a rendition or an analysis marks every public entity that shows it.
- The rules of a managed profile change what is visible without changing entities, so its copies
  compare the visible IDs as well.

**Selections run in SQL.** Tracks are listed by album, disc and number, and albums by creation, which
indexes cover. Artists and playlists are ordered by `compareNames`, which needs a stored sort key.
Profile rules become a condition of the query.

**Search narrows down in SQL first.** Folded texts are stored with the library. SQL finds the
documents that contain every word, and the existing matcher ranks those, which gave the same results
as matching everything. Readings of kanji cannot be found that way and are matched once per distinct
text; in QuickJS that took 1.3 s for 100,000 tracks, so the native host gets a matcher in Rust.

**Playing everything sends no list.** The order of a queue made from the library is resolved where
the library is, and pages receive the entries around the current one.

## Stages

Each stage can be released on its own.

1. **Operations.** Done. The integrity check compares each page of the bucket's listing with the same
   range of keys in the database. A compressed backup waits in the database and is streamed from there,
   and restores already read theirs as a stream. With 100,000 tracks each ran in a heap of 100 MB. A
   backup is still read in a single turn, so that no write falls between two tables: that took 11 s on
   a computer, during which the library answers nothing, and has to stay below the 30 s of CPU time
   that Cloudflare allows. Check this on Cloudflare in the next stage.
2. **Synchronization.** Done, but for measuring it on Cloudflare. Triggers fill the table of changes
   (`changes-schema.ts`), and the SQL copy follows it in steps of 500 entities (`changes.ts`). With
   100,000 tracks, the copy follows one edit in 3 ms instead of 4.8 s. What a managed profile sees is
   computed in SQL (`scope.ts`). The apps and browsers still synchronize as before, through
   `sync_events`.
3. **Reads on the server.** Done, but for measuring it on Cloudflare. What a profile sees is a condition
   in SQL (`scope.ts`), with which pages, contexts to play (`parts.ts`), search (`search.ts`), media
   and the play history query the database. Folded texts to search and keys to sort names by are kept in
   `library_texts`, which follows `entity_changes` when it is read (`texts.ts`). The agent tools and
   the CLI read entities by ID, search and match on the server (`contents.ts`). With 100,000 tracks a
   page takes about 10 ms, a search 0.1 to 0.3 s, and one by reading 1.1 s. Only `/snapshot` and
   `/sync`, for the present apps and pages, still read the whole library.
4. **Pages.** Done, but for measuring them on Cloudflare. In browsers that are online, pages and
   dialogs ask the server for what they show. Judged on a phone in December 2026, waiting for it is
   acceptable. Lists read stretches of 100 items from `/library/list`, as far as they are drawn
   (`remote-list.svelte.ts`). Home and the pages of collections read `/library/part`, with all tracks
   of the collection (`remote-part.svelte.ts`), and show edits before they are sent. Pickers search on
   the server. The player fetches the order of tracks from `/library/track-ids`, 16 bytes per track,
   and the tracks themselves shortly before they play (`remote-tracks.svelte.ts`). Playing no longer
   waits for the library.
   Components take what they show from the functions of `watch-library.svelte.ts`, `page-list.svelte.ts`
   and `collection-page.svelte.ts`, which also have it read, whichever side holds the library.
   They ask `LibraryState`, which has a `LibraryReader` answer: `ServerLibrary` in browsers that are
   online, `DeviceLibrary` in the apps and for what a browser saved.
   Browsers no longer load the library. Offline they show the saved tracks and what surrounds them
   (`saved-library.svelte.ts`), read again at most once a minute while the library changes. What a
   profile would show with rules being edited is computed on the server (`visibility-preview.ts`),
   which takes 0.4 s with 100,000 tracks.
5. **Native apps.** In progress. The host answers the requests of `ServerLibrary` from its SQLite
   copy, online and offline, so that the apps show pages as browsers do. `crates/search` folds, ranks
   and sorts names in Rust as `packages/core/src/search` does, with the same tables and test cases.
   `crates/library` keeps the copy, with columns and indexes to select by, and reads from it.

   Measured with 100,000 tracks on a Pixel 10a (`crates/library/examples/measure.rs`): the first copy
   takes 7.5 s and 303 MB, a page of a list 7 to 14 ms, a search 18 to 365 ms, and taking over one
   edit less than 20 ms. The steps:

   1. The remaining requests: views, tracks to play, entities by ID, artists by name, similar names,
      and `tag:` in searches. Compare them with the answers of `packages/core`.
   2. A feed of changes for the host, from `entity_changes`, some hundreds of entities at a time, also
      for the first copy. The host reads it by itself, and pages only learn the new revision. For a
      managed profile, it includes what becomes visible or hidden.
   3. The host uses `crates/library`. Its present table of entities is dropped and read again.
   4. Edits that wait to be sent. The page computes what they make of the entities, with
      `applyPendingCommands` as now, and gives the results to the host, which shows them in place of
      its own until they are sent. So lists and search have them too, and offline editing stays.
   5. The apps use `ServerLibrary`, with the host as the server, which leaves `DeviceLibrary` to what
      browsers saved.

6. **Removal** of the whole-library responses and caches.
