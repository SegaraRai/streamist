# @streamist/cli

## 0.16.0

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.16.0
  - @streamist/cli-linux-arm64@0.16.0
  - @streamist/cli-linux-x64@0.16.0
  - @streamist/cli-win32-x64@0.16.0

## 0.15.0

### Patch Changes

- A long-running command now continues when the connection drops for a moment while its sign-in is being renewed. Previously, every later request of that command failed until you ran it again.

- When the text encoding of a CUE sheet is unclear, the importer now picks the one in which the sheet names the audio files that are actually there, and asks only if that does not settle it.

- When multiple CUE sheets in a folder reference the same audio (such as `Disc.cue` and `Disc.tag.cue`), the importer now selects the one with the most index points (breaking ties by metadata count) and reports the others as skipped. Text encoding is prompted only if the selected CUE sheet's encoding is ambiguous. Previously, this either failed or imported the same recording twice when the audio existed in two formats.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.15.0
  - @streamist/cli-linux-arm64@0.15.0
  - @streamist/cli-linux-x64@0.15.0
  - @streamist/cli-win32-x64@0.15.0

## 0.14.1

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.14.1
  - @streamist/cli-linux-arm64@0.14.1
  - @streamist/cli-linux-x64@0.14.1
  - @streamist/cli-win32-x64@0.14.1

## 0.14.0

### Minor Changes

- Merging albums now lets you remap each source disc's number on the target album so two single-disc albums do not get combined onto disc 1. The merge dialog suggests unused disc numbers when track numbers conflict; the CLI accepts `streamist album merge SOURCE TARGET --disc 1:2`, and agents pass `discNumbers`. Each disc's title and catalog number move with it, and when both albums define metadata for the same disc number, missing fields are filled in rather than dropped. Files that finish importing after the merge, and tracks restored from the trash, get the remapped disc numbers too.

- Importing files from multiple albums at once now creates a separate album for each instead of combining all tracks into one. The Import page and `streamist upload` read album title and album artist tags from loose audio files (without a CUE sheet) and match lyrics files by track filename. Ambiguous companion files (artwork, rip logs, notes) are skipped when multiple albums are detected and reported so you can add them on each album's page. `streamist upload` also no longer silently skips unmatched lyrics files: single-album imports now attach them to the album.

### Patch Changes

- `streamist upload` and `streamist hash` now include loose audio files in a directory that are not referenced by its CUE sheets, matching the Import page (previously they were silently ignored). Alternate-format duplicates of audio referenced by a CUE sheet—such as `disc.flac` alongside `disc.wav`—are skipped and reported instead of being imported as a duplicate single-track file on the Import page. Rip logs, images, and other companion files are matched to the CUE sheet or audio file with the same filename stem (such as `Disc1.log` with `Disc1.cue`), even when importing multiple albums.

- Artist and album merge previews are now requested with `POST`, like the other previews. Update the CLI and the apps along with the server: older ones can no longer preview a merge. An agent whose artist merge preview is refused now gets the reason.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.14.0
  - @streamist/cli-linux-arm64@0.14.0
  - @streamist/cli-linux-x64@0.14.0
  - @streamist/cli-win32-x64@0.14.0

## 0.13.0

### Minor Changes

- The language of an album, a track or an artist now says that it is the language of its title or name, not of its lyrics: "Title language" and "Name language" in the edit dialogs, `titleLanguage` and `nameLanguage` for the CLI (`--set titleLanguage=ja`) and agents, and `title_language`, `title_language_from_album` and `name_language` in SQL queries. Commands and queries that use `language` have to be changed; what you have set is kept.

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.13.0
  - @streamist/cli-linux-arm64@0.13.0
  - @streamist/cli-linux-x64@0.13.0
  - @streamist/cli-win32-x64@0.13.0

## 0.12.1

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.12.1
  - @streamist/cli-linux-arm64@0.12.1
  - @streamist/cli-linux-x64@0.12.1
  - @streamist/cli-win32-x64@0.12.1

## 0.12.0

### Minor Changes

- The instance owner can back up the accounts and every library at any time, not only once a day: with "Back up now" on the Instance page, `streamist backups run`, or the `start_backup` agent tool. A backup cannot be started while another one runs, nor from 15 minutes before the daily one until 5 minutes after it.

- `streamist hash PATH` prints the hash of the decoded audio of local files, for each track that importing them would make. It is the `pcm_sha256` that the library records, so you can look up whether the library already has the same audio. The `queries` guide now says how the hash is made and how to reproduce it with FFmpeg.

### Patch Changes

- The queue that `streamist playback play TRACK_ID...` starts has the context `tracks`, so `playback status` shows it and the playback history records it.

- The sign-in page says what Streamist does: "Play your music anywhere." It no longer calls playback lossless, since music streams as compact Opus versions. In Japanese, its text breaks between phrases in browsers that support it. The descriptions of the installable web app and of the CLI package on npm are clearer too.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.12.0
  - @streamist/cli-linux-arm64@0.12.0
  - @streamist/cli-linux-x64@0.12.0
  - @streamist/cli-win32-x64@0.12.0

## 0.11.0

### Minor Changes

- Pages, search, agent tools and CLI commands read only what they need from the library, so they stay fast in large libraries. Search results from agents and the CLI now match the search page, including by release year and artist line. The CLI needs a server of this version.

### Patch Changes

- The server no longer sends a whole library at once: `GET /api/library/snapshot` and `GET /api/library/sync` are gone, and `GET /api/bootstrap` needs a `view`. Update the Windows and Android apps along with the server: older ones cannot load the library from it. `streamist library usage` no longer lists the sync history, which is not kept any more.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.11.0
  - @streamist/cli-linux-arm64@0.11.0
  - @streamist/cli-linux-x64@0.11.0
  - @streamist/cli-win32-x64@0.11.0

## 0.10.0

### Minor Changes

- Library SQL queries return the text that joins each credit to the one before it (`credits.leading_join`) and whether a track's language comes from its album (`tracks.language_from_album`), so agents can edit credits and languages from query results without losing separators or overriding inherited values.

- An artist whose name holds several, such as "A feat. B", can be split: its credits are replaced in place by credits of each artist, after a preview that shows every artist line that would change. Use Split on the artist page, `streamist artist split`, or the agent tools `preview_artist_split` and `split_artist`. The browser fills in the artists it finds in the name, such as those joined by "&", "/" or "×" and singers given as "(CV. Actor)". Split is unavailable for an artist that no album or track credits.

- A guide explains how to query the library with SQL: the tables and columns, the limits, common mistakes and examples. Read it with `streamist guide queries`, or as an agent with `read_guide`. It replaces `streamist library query --schema` and the agent tool `get_library_schema`.

- Settings hold a library policy: how you want your library organized, in your own words. Agents read it before they edit, with `get_library_policy`, and can read guides such as the one on crediting artists with `read_guide`; only you can change it, in your browser. `streamist policy` and `streamist guide` print them.

- Credits have a vocalist role for those who sing without being named in the artist line, such as the voice actor of a character. Their tracks are listed and played on their artist page like those of a featured artist.

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.10.0
  - @streamist/cli-linux-arm64@0.10.0
  - @streamist/cli-linux-x64@0.10.0
  - @streamist/cli-win32-x64@0.10.0

## 0.9.0

### Minor Changes

- The CLI and agents can add, rename, move and delete the attachments of an album: `streamist attachment`, and the MCP tools `prepare_attachment_upload`, `finish_attachment_upload`, `update_attachment`, `move_attachment` and `delete_attachment`. `streamist upload` of a directory with a single import now sends the rip logs, notes and PDF booklets beside the music too.

- Albums keep files such as rip logs, notes and booklets in PDF as attachments. The ones that come with an import are attached to its album, and may be up to 200 MB instead of 1 MB; a library repair attaches those of earlier imports. Attachments are part of an album's export of originals, and deleting one keeps it in the trash for 30 days. `streamist download` and `streamist link` take attachment IDs and `--attachments`, and agents find attachments with `get_collection` and `query_library` and download them with `get_media_links`.

- Searching finds words in any order, such as an artist and then a title.

- The LRC files of an import are kept as attachments of its album, beside its logs and booklets, and can be downloaded again; until now they were stored where nothing showed them. A library repair attaches those of earlier imports. An album takes up to 500 attachments instead of 100, and an import may bring more. A CUE sheet is deleted with the last audio file it cuts, even when artwork from the same import stays.

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.9.0
  - @streamist/cli-linux-arm64@0.9.0
  - @streamist/cli-linux-x64@0.9.0
  - @streamist/cli-win32-x64@0.9.0

## 0.8.0

### Minor Changes

- After signing in, the browser shows a page of your instance that says whether the CLI is connected.

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.8.0
  - @streamist/cli-linux-arm64@0.8.0
  - @streamist/cli-linux-x64@0.8.0
  - @streamist/cli-win32-x64@0.8.0

## 0.7.0

### Minor Changes

- Library queries can find albums, artists and playlists without artwork, tracks without lyrics or with timed (LRC) lyrics, tracks by codec, sample rate and bit depth, tracks cut by a CUE sheet, tracks that cannot be streamed, discs by catalog number, and tracks whose file had other tags. `source_files` counts an uploaded file once however many tracks share it, `disc_count` of an album now counts the discs that have tracks, and the schema tells the limits a query runs into.

- An `.lrc` file imported beside an audio file of the same name becomes the lyrics of its track, before those in its tags. Of the lyrics in the tags, timed ones (`SYNCEDLYRICS`) now go before plain ones.

### Patch Changes

- The tools and commands that edit a track say that its lyrics may be in the LRC format.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.7.0
  - @streamist/cli-linux-arm64@0.7.0
  - @streamist/cli-linux-x64@0.7.0
  - @streamist/cli-win32-x64@0.7.0

## 0.6.0

### Minor Changes

- Streamist remembers what you played: every play on every device, with when it was and how long you listened, also while offline. The new Playback history page, linked from Settings and from the player's recent activity, lists it and erases one play, a period or everything. Each profile has a history of its own, and it keeps a track's name after the track is deleted.

  Agents and the CLI can query it as the SQL tables `plays` and `track_plays`, with play counts, skips and when a track was last played, if you allow them to see your playback history when they connect. Those connected already do not see it until they connect again. Erasing takes a browser signed in to Streamist.

- See what an album merge or an edit of many tracks would do before it happens. In the CLI, `streamist track batch-update` and `streamist album merge` take `--dry-run`, and `album merge` shows the same summary before it asks. It names what would be lost too, such as discs whose number is taken and artists that nothing credits any more. If the library changes while you decide, the merge stops instead of going ahead.

  Agents get the same with the tools `preview_batch_update` and `preview_album_merge`. They must preview an album merge before they can make it, as with artists.

  A managed profile can no longer preview artist merges, which showed names that it hides. It never could make them.

- Search is less particular about how you type. Accents, upper and lower case, full-width and half-width letters, spaces and punctuation no longer matter, so "beyonce" finds "Beyoncé" and "acdc" finds "AC/DC". Sort names are searched too. What is written like your search comes first. The fields that choose an artist, album, playlist or tag work the same way.

  Japanese can also be found by its reading: こもれび finds 木漏れ日, hiragana and katakana count as the same, and so do the forms of a kanji, such as 髙橋 and 高橋. What may only be read like your search is listed last. If a name is not found by its reading, enter the reading as its sort name.

  Edits of many tracks chosen by a search, from the CLI or an agent, are as strict as before: they do not follow these new matches, and change only tracks with that text in the title or an artist name. To change what a search found, give its track IDs.

### Patch Changes

- Names and texts are tidied before they are sent.

- Options that take a number say which ones they accept, and downloads and conversions run at most 16 at once.

- A short failure of the database no longer signs out an app, CLI or agent that renews its sign-in just then. The CLI tells such a failure from a sign-in that has ended.

- An artist that nothing credits any more is deleted when you edit the last credit away, unless you gave them a description, sort name, alias, or image, or something in the trash credits them. The library check reports the artists left over from before, and a repair deletes them.

- Signing in suggests the name of your computer for the connection.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.6.0
  - @streamist/cli-linux-arm64@0.6.0
  - @streamist/cli-linux-x64@0.6.0
  - @streamist/cli-win32-x64@0.6.0

## 0.5.0

### Minor Changes

- `streamist login` accepts a bare domain such as `streamist.example.com`, as does `STREAMIST_ORIGIN`, and opens the sign-in page in your browser when you press Enter. Opening the printed link yourself still works, and scripts only get the link.

- `streamist login` works over SSH: approve the sign-in in a browser on any computer and paste the code it shows into the terminal. `--code` does the same where the CLI cannot tell, such as in a container. The server must be updated too.

  On Linux without a Secret Service, such as most servers and containers, the CLI now keeps the sign-in in a file that only your user can read, and says so. It used to be kept where it could disappear when the connection ended. Sign in once more there after updating.

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.5.0
  - @streamist/cli-linux-arm64@0.5.0
  - @streamist/cli-linux-x64@0.5.0
  - @streamist/cli-win32-x64@0.5.0

## 0.4.0

### Minor Changes

- The CLI and MCP tools can act as a managed profile. `--profile NAME`, `STREAMIST_PROFILE` or `streamist profile use NAME` choose one for the CLI, and the MCP tools that read the library or control playback take a `profile` argument and say which profile answered; both act as the owner otherwise. `list_profiles` also returns the profile tools use by default, and `streamist profile list` marks it.

### Patch Changes

- The language can follow each device: new accounts, and accounts set to "Same as this device", show the language the browser or app asks for, and pages before signing in do too. Languages are stored as en or ja; the CLI and agents accept auto as well.

- Drop compatibility with earlier releases: the server, apps and CLI must be updated together. Apps signed in before per-account device keys sign in again, and browsers signed in before session IDs sign in again. The server no longer serves the library-only bootstrap answer or /media/variant links, and the transcoder accepts only batch and inspect jobs.

- Albums, tracks and artists can carry the language their names are written in, such as ja or zh-Hant. The edit dialogs, the CLI (--set language=ja) and agents set it; a track left unset follows its album, and anything unset is still guessed from its text. Titles use it to break lines and choose glyphs.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.4.0
  - @streamist/cli-linux-arm64@0.4.0
  - @streamist/cli-linux-x64@0.4.0
  - @streamist/cli-win32-x64@0.4.0

## 0.3.0

### Minor Changes

- The CLI and agents can do what the app does with a library. Both can delete albums, artists, tracks, playlists and images, merge albums, rename and move images, retry an import, manage profiles and what each sees, check and repair the library, read its usage, and change the account's name and language. The CLI also manages tags, and agents can import music over MCP. An agent in a page asks before it deletes, merges or repairs.

  Removing an import from the history no longer fails when it imported every file.

- The instance owner can see how the daily backups went: the Instance page shows the latest run, when the last complete one finished and when the next is due, and warns when a backup failed, missed a library, or has not finished for two days. `streamist backups` and the `get_backup_status` agent tool tell the same, and the command exits with 1 when the latest backup was incomplete.

- Exporting an encoded image now uses its largest rendered rendition instead of the 640 px preview. Offline storage now lets each device choose its saved audio quality (96 kbps or 192 kbps) and maximum artwork width (640, 960, or 1600 px), avoiding caching 2560/4096 px images offline.

- Credits now support editing and preserving per-credit display names (`creditedAs`): the credit editor exposes a "Credited as" field, playback views show `creditedAs`, and merging artists keeps the source artist's name as `creditedAs` by default (with an option to turn it off in the UI, CLI, and MCP). Artists can now edit their aliases in the UI, and imports match unique aliases against existing artists while keeping the tag's wording in `creditedAs`. Merged albums and artists also record redirects so old album and artist URLs redirect to the target.

- Playing from the tracks page or an artist plays the whole list, however large the library: devices share only which list plays, and each builds it from its own library. The CLI and the MCP server report the playing context instead of every queued track, and list the queue a page at a time with `streamist playback queue` and the `get_playback_queue` tool.

- Agents can answer questions about the library with one read-only SQL query through the new `query_library` tool (its tables come from `get_library_schema`), and so can you with `streamist library query`. Queries read tables of tracks, albums, artists, credits, tags and playlists that hold only what your profile shows, kept apart from the library so that a slow query cannot hold up playback or sync.

- Support running library repair metadata backfills and image refreshes locally via `streamist library repair --local` using `streamist-transcoder local` against signed R2 URLs instead of Cloudflare Containers.

- An import that waits for a computer to convert it can be handed to the server or removed: in the import history, with `streamist job cloud` and `streamist job remove`, or by an agent.

- The play queue is rebuilt around entries. Playing a track from the middle of a list now continues with the tracks after it, the same track can be queued twice, turning shuffle off restores the original order, "Play next" and "Add to queue" play before the rest of the list, a track that cannot play is skipped, and when the queue finishes it returns to its first track, ready to play again. Remote queue edits name the entry they mean, so they no longer hit a neighbour. Dragging the volume slider of another device no longer snaps back.

- Albums now offer 'Move tags to tracks' (and CLI/MCP equivalents) to copy chosen album tags onto every track on the album and remove them from the album in one atomic step. MCP (batch_update_tracks) and CLI (streamist track batch-update) now support editing multiple tracks at once by ID or search query, including adding or removing tags, setting genre or release date, and replacing credits.

- Add tracks to the queue with `streamist playback enqueue`; `streamist playback queue` now lists the queue. The CLI no longer fails to start because both commands shared the name `queue`.

- Deleting a track, album, artist, playlist, image or tag now moves it to the trash, where it stays with its files for 30 days. Restore it from the new Trash page, with `streamist trash restore`, or with the `restore_trash` tool; a track whose album was deleted after it comes back once the album does. Only the website can empty the trash or delete something from it right away: the new `library:purge` permission is never granted to apps, the CLI or agents.

- Download the originals a deletion in the trash still holds as one ZIP, to rescue files that cannot be restored: from the Trash page, with `streamist trash download`, or with the `get_trash_originals` tool. The Trash page also shows how many days each deletion has left and sorts by when it was deleted, when it goes for good, size or name. The actions in the rows of Settings and the Trash page are now icon buttons, named by their tooltips.

### Patch Changes

- `streamist album delete --help` and the like say "an album" rather than "a album".

- `streamist library query --json` now says on standard error when the rows were cut short, as it already did without `--json`.

- Several `streamist` commands can run at the same time for one account without signing it out. They take turns refreshing the sign-in and reuse its access token until it expires.

- Imports take up to 48 pictures embedded in each audio file, such as the back cover and the disc, instead of only the front cover. Each is kept as an original you can download. The import history says when a file embeds more.

- Importing a CUE sheet with an empty value such as `PERFORMER ""` no longer fails with a server error. The empty value counts as missing, so the track takes the album's performer.

- Checking a library now looks at every file in storage and every finished import, not just the latest 500 of each, so a check that finds nothing means nothing is missing. It also takes far fewer requests to storage. `streamist library check` and `repair` say when an older server checked only part of the library.

- AAC files in MP4 import without the silence their encoder added at the start and end, so albums play without gaps. Opus files can be imported, and Matroska and WebM files are no longer rejected for having an unknown length.

- Images are now rendered at 80, 160, 320, 640, 960, 1600, 2560 and 4096 pixels wide, so every screen gets a size close to what it shows. Repairing the library (`streamist library repair`, or the `repair_library` tool) renders images of the old sizes again from their originals on the server and deletes the old files; check reports how many are left.

- The import history keeps the names of files that were deleted afterwards, says how many more files a job has in your language, and no longer shows jobs you discarded. The CLI lists an album's tracks in disc and track order.

- Audio files with an embedded CUE sheet tag (Vorbis Comment, APEv2, ID3v2, or MP4) are now split into tracks automatically during import. When an embedded CUE sheet's text encoding is unclear or it cannot be read, the import pauses so you can choose its encoding or retry ignoring the CUE sheet.

- CUE sheets with comments, nonstandard commands such as COMPOSER, or other FILE types can be imported, as can EAC's sheets for separate files with gaps appended. Audio before the first track, such as a hidden track, is now kept at the start of that track.

- Streamist is available under the MIT License. Settings show its version, and the server's when an installed app differs from it, and list the licenses of the open-source libraries it is built with. The CLI and the Windows app come with the licenses of the program that converts music on your computer.

- A finished import can be removed from the import history, from the page, with `streamist job remove`, or by an agent with the `remove_job` tool. What it imported stays in the library; the files that failed to import are deleted, after the page asks.

- `streamist library usage` also counts the import history and sync history the library keeps, so that what grows can be found.

- Uploads and other requests no longer fail while the server is being updated. The web app and the CLI wait for the update, up to ten minutes, and send the request again; the web app says that it is waiting.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.3.0
  - @streamist/cli-linux-arm64@0.3.0
  - @streamist/cli-linux-x64@0.3.0
  - @streamist/cli-win32-x64@0.3.0

## 0.2.1

### Patch Changes

- The npm packages are now published through npm's trusted publishing, which ties each version to this repository's release workflow instead of a stored token.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.2.1
  - @streamist/cli-linux-arm64@0.2.1
  - @streamist/cli-linux-x64@0.2.1
  - @streamist/cli-win32-x64@0.2.1

## 0.2.0

### Minor Changes

- The first release of Streamist, a personal music streaming service that you host on your own Cloudflare account.

  - **Import**: upload FLAC, WAV, AIFF, ALAC, AAC, MP3, Vorbis, Monkey's Audio, TAK, TTA and WavPack, with CUE sheets in many text encodings. Tags, credits, lyrics and artwork are read from the files, and every track is measured for loudness and transcoded to Opus. The originals are kept.
  - **Library**: albums with several discs, artist credits with roles, playlists, tags, and images for albums, artists and playlists. Profiles show only part of the library.
  - **Playback**: play in the browser or in the Windows and Android apps, and control any open device from another one.
  - **Offline**: save tracks, albums, artists and playlists on a device. The web app and the native apps open without a connection and send your edits when it returns.
  - **Export**: download the files of an album, artist or playlist as one ZIP archive.
  - **Accounts**: sign in with passkeys, invite others with single-use links, and see and disconnect browsers and connected apps.
  - **CLI**: `streamist` imports, downloads and edits music, controls playback, and can transcode on your own computer.
  - **AI agents**: the MCP endpoint at `/mcp`, WebMCP in the web app, and the CLI offer the library to the agent you choose, within the permissions you grant. Streamist itself contains no AI features.

### Patch Changes

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.2.0
  - @streamist/cli-linux-arm64@0.2.0
  - @streamist/cli-linux-x64@0.2.0
  - @streamist/cli-win32-x64@0.2.0
