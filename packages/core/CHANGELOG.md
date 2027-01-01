# @streamist/core

## 0.16.0

## 0.15.0

## 0.14.1

## 0.14.0

## 0.13.0

## 0.12.1

## 0.12.0

### Minor Changes

- The instance owner can back up the accounts and every library at any time, not only once a day: with "Back up now" on the Instance page, `streamist backups run`, or the `start_backup` agent tool. A backup cannot be started while another one runs, nor from 15 minutes before the daily one until 5 minutes after it.

## 0.11.0

## 0.10.0

### Minor Changes

- Library SQL queries return the text that joins each credit to the one before it (`credits.leading_join`) and whether a track's language comes from its album (`tracks.language_from_album`), so agents can edit credits and languages from query results without losing separators or overriding inherited values.

- An artist whose name holds several, such as "A feat. B", can be split: its credits are replaced in place by credits of each artist, after a preview that shows every artist line that would change. Use Split on the artist page, `streamist artist split`, or the agent tools `preview_artist_split` and `split_artist`. The browser fills in the artists it finds in the name, such as those joined by "&", "/" or "×" and singers given as "(CV. Actor)". Split is unavailable for an artist that no album or track credits.

- A guide explains how to query the library with SQL: the tables and columns, the limits, common mistakes and examples. Read it with `streamist guide queries`, or as an agent with `read_guide`. It replaces `streamist library query --schema` and the agent tool `get_library_schema`.

- Settings hold a library policy: how you want your library organized, in your own words. Agents read it before they edit, with `get_library_policy`, and can read guides such as the one on crediting artists with `read_guide`; only you can change it, in your browser. `streamist policy` and `streamist guide` print them.

- Credits have a vocalist role for those who sing without being named in the artist line, such as the voice actor of a character. Their tracks are listed and played on their artist page like those of a featured artist.

### Patch Changes

- Merging artists no longer leaves the artist credited twice on albums and tracks that credited both in the same role. One credit remains, with the credited name if either had one. The same goes for splitting an artist and for restoring items from the trash after a merge.

## 0.9.0

### Minor Changes

- The CLI and agents can add, rename, move and delete the attachments of an album: `streamist attachment`, and the MCP tools `prepare_attachment_upload`, `finish_attachment_upload`, `update_attachment`, `move_attachment` and `delete_attachment`. `streamist upload` of a directory with a single import now sends the rip logs, notes and PDF booklets beside the music too.

- Albums keep files such as rip logs, notes and booklets in PDF as attachments. The ones that come with an import are attached to its album, and may be up to 200 MB instead of 1 MB; a library repair attaches those of earlier imports. Attachments are part of an album's export of originals, and deleting one keeps it in the trash for 30 days. `streamist download` and `streamist link` take attachment IDs and `--attachments`, and agents find attachments with `get_collection` and `query_library` and download them with `get_media_links`.

- The LRC files of an import are kept as attachments of its album, beside its logs and booklets, and can be downloaded again; until now they were stored where nothing showed them. A library repair attaches those of earlier imports. An album takes up to 500 attachments instead of 100, and an import may bring more. A CUE sheet is deleted with the last audio file it cuts, even when artwork from the same import stays.

## 0.8.0

## 0.7.0

### Minor Changes

- Library queries can find albums, artists and playlists without artwork, tracks without lyrics or with timed (LRC) lyrics, tracks by codec, sample rate and bit depth, tracks cut by a CUE sheet, tracks that cannot be streamed, discs by catalog number, and tracks whose file had other tags. `source_files` counts an uploaded file once however many tracks share it, `disc_count` of an album now counts the discs that have tracks, and the schema tells the limits a query runs into.

- Settings can change what a connected CLI or agent may do, without connecting it again: open its permissions under Connected apps. The change applies at once. Only a browser signed in to Streamist can make it, so no app or agent can give itself more.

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

- Library queries (`query_library` and `streamist library query`) work again on instances that ran them before languages were added; they answered `query_timeout` to every query, however small. When a query's tables cannot be brought up to date with the library, the answer is now `query_unavailable`, which says that changing the query does not help.

## 0.5.0

### Patch Changes

- The player bar and Now Playing show what plays, on which device and what comes next as soon as the page appears, instead of joining it a moment later. Controls used before the page has connected to your other devices take effect once it has.

- Settings lists your tags, and Search shows its results, as soon as the page appears, also when the library is large. A playlist, album or artist whose tracks are still loading no longer plays only some of them.

## 0.4.0

### Minor Changes

- The CLI and MCP tools can act as a managed profile. `--profile NAME`, `STREAMIST_PROFILE` or `streamist profile use NAME` choose one for the CLI, and the MCP tools that read the library or control playback take a `profile` argument and say which profile answered; both act as the owner otherwise. `list_profiles` also returns the profile tools use by default, and `streamist profile list` marks it.

- MCP uploads take files up to the 2 GiB upload limit: prepare_import_upload and prepare_image_upload answer with a URL for each 64 MiB part of a large file, finish_import_upload and finish_image_upload take the parts' ETags, and renew_upload_urls signs URLs that expired again. The files of an import may be uploaded in any order, as committing binds audio to the FILE lines of its CUE sheet by name, so the upload tools no longer ask for a CUE binding, a kind or a media type, which the file name gives. Images uploaded without a name take their file name without its extension, as the CLI already did. A SHA-256 given only when finishing an upload is now checked against the file as well, not only one given when preparing it.

### Patch Changes

- Playing a track of a multi-disc album queues the whole album, and Shuffle on the Tracks page starts from a random track. Each performer in an artist line links to its own page, and credits that share a role can have their own separator. Edit dialogs no longer close on an outside click; a new contributor starts empty; artist and album fields keep a newly created name, settle an exact match on Tab, and offer options for their current value when reopened. The image viewer goes to the previous or next image with the arrow keys and shows originals again, artwork that fails to load keeps its colors, the release date field no longer logs a pattern error, search keeps its query when you come back to it, and settings changed in one tab apply in the others.

- MCP and WebMCP tools describe their arguments where the name and type leave the meaning open, such as baseRevision, artist credits, release dates, playback commands, CUE bindings and the IDs other tools list, so agents fill them in without guessing. The upload tools also tell agents to send the best files at hand as they are, since Streamist keeps the originals and makes its own streaming copies and image sizes.

- A new or renamed profile needs a name no other profile has, whatever its case, and a managed profile cannot be named "owner", which stands for the owner's profile in the CLI and agent tools. Profiles that already share a name keep it.

## 0.3.0

### Minor Changes

- The CLI and agents can do what the app does with a library. Both can delete albums, artists, tracks, playlists and images, merge albums, rename and move images, retry an import, manage profiles and what each sees, check and repair the library, read its usage, and change the account's name and language. The CLI also manages tags, and agents can import music over MCP. An agent in a page asks before it deletes, merges or repairs.

  Removing an import from the history no longer fails when it imported every file.

- Record effective PCM bit depth and stereo phase correlation in audio analysis, and capture raw source tags during inspect-only audio metadata backfills.

- Measure a 96-bin linear long-term frequency spectrum and effective cutoff frequency (`streamist-audio-analysis/2`) on decoded audio sources, and extend library repair to backfill missing image placeholders, source technical info, and updated audio analysis without re-encoding media variants.

- The instance owner can see how the daily backups went: the Instance page shows the latest run, when the last complete one finished and when the next is due, and warns when a backup failed, missed a library, or has not finished for two days. `streamist backups` and the `get_backup_status` agent tool tell the same, and the command exits with 1 when the latest backup was incomplete.

- Credits now support editing and preserving per-credit display names (`creditedAs`): the credit editor exposes a "Credited as" field, playback views show `creditedAs`, and merging artists keeps the source artist's name as `creditedAs` by default (with an option to turn it off in the UI, CLI, and MCP). Artists can now edit their aliases in the UI, and imports match unique aliases against existing artists while keeping the tag's wording in `creditedAs`. Merged albums and artists also record redirects so old album and artist URLs redirect to the target.

- Track details show the CUE sheet a track was cut from, with a button to export it, and the image viewer and image manager show the original image's file name and size. The public library now carries the CUE sheet of a track's source file and an image's own source file.

- Images are now rendered at 80, 160, 320, 640, 960, 1600, 2560 and 4096 pixels wide, so every screen gets a size close to what it shows. Repairing the library (`streamist library repair`, or the `repair_library` tool) renders images of the old sizes again from their originals on the server and deletes the old files; check reports how many are left.

- Pages of a library of thousands of tracks open quickly and no longer run the server out of memory. The server sends only what a page shows, and the app opens the rest from this device and fetches only what changed since.

- Playing from the tracks page or an artist plays the whole list, however large the library: devices share only which list plays, and each builds it from its own library. The CLI and the MCP server report the playing context instead of every queued track, and list the queue a page at a time with `streamist playback queue` and the `get_playback_queue` tool.

- Add library check and repair UI in Settings (with live progress, persisted last-check summary, and local repair on Windows native), weekly scheduled dry-run library checks, a "Reload library" cache reset button in Settings, and automatic recovery when the native `offline.db` SQLite database is corrupt.

- Agents can answer questions about the library with one read-only SQL query through the new `query_library` tool (its tables come from `get_library_schema`), and so can you with `streamist library query`. Queries read tables of tracks, albums, artists, credits, tags and playlists that hold only what your profile shows, kept apart from the library so that a slow query cannot hold up playback or sync.

- Support running library repair metadata backfills and image refreshes locally via `streamist library repair --local` using `streamist-transcoder local` against signed R2 URLs instead of Cloudflare Containers.

- Encode a compact 40-byte Oklab DCT spatial placeholder (`v1:<base64url>`) alongside each uploaded image and decode it into a blurred loading backdrop in the web and native apps, falling back to palette gradients for older images.

- The play queue is rebuilt around entries. Playing a track from the middle of a list now continues with the tracks after it, the same track can be queued twice, turning shuffle off restores the original order, "Play next" and "Add to queue" play before the rest of the list, a track that cannot play is skipped, and when the queue finishes it returns to its first track, ready to play again. Remote queue edits name the entry they mean, so they no longer hit a neighbour. Dragging the volume slider of another device no longer snaps back.

- Deleting a track, album, artist, playlist, image or tag now moves it to the trash, where it stays with its files for 30 days. Restore it from the new Trash page, with `streamist trash restore`, or with the `restore_trash` tool; a track whose album was deleted after it comes back once the album does. Only the website can empty the trash or delete something from it right away: the new `library:purge` permission is never granted to apps, the CLI or agents.

- Download the originals a deletion in the trash still holds as one ZIP, to rescue files that cannot be restored: from the Trash page, with `streamist trash download`, or with the `get_trash_originals` tool. The Trash page also shows how many days each deletion has left and sorts by when it was deleted, when it goes for good, size or name. The actions in the rows of Settings and the Trash page are now icon buttons, named by their tooltips.

### Patch Changes

- Deleting an album deletes its tracks with it, as the dialog says, instead of failing for every album that has any, and no longer ends on an error page. When a confirmed action fails, its dialog now says why.

- Imports take up to 48 pictures embedded in each audio file, such as the back cover and the disc, instead of only the front cover. Each is kept as an original you can download. The import history says when a file embeds more.

- Importing a CUE sheet with an empty value such as `PERFORMER ""` no longer fails with a server error. The empty value counts as missing, so the track takes the album's performer.

- Checking a library now looks at every file in storage and every finished import, not just the latest 500 of each, so a check that finds nothing means nothing is missing. It also takes far fewer requests to storage. `streamist library check` and `repair` say when an older server checked only part of the library.

- Keep Up next and swipe previews in sync with repeat and shuffle across devices. Manual skips leave repeat one and resume repeat all.

- Open pages hear from the server, through the connection that carries playback, when an import moves on, and show it at once instead of asking every few seconds. A page without that connection still asks as before.

- The import history keeps the names of files that were deleted afterwards, says how many more files a job has in your language, and no longer shows jobs you discarded. The CLI lists an album's tracks in disc and track order.

- Load session, profiles, playback and library together on startup while retaining offline access and compatibility with existing clients.

- Audio files with an embedded CUE sheet tag (Vorbis Comment, APEv2, ID3v2, or MP4) are now split into tracks automatically during import. When an embedded CUE sheet's text encoding is unclear or it cannot be read, the import pauses so you can choose its encoding or retry ignoring the CUE sheet.

- CUE sheets with comments, nonstandard commands such as COMPOSER, or other FILE types can be imported, as can EAC's sheets for separate files with gaps appended. Audio before the first track, such as a hidden track, is now kept at the start of that track.

- Changes to your library made elsewhere, such as on another device, in another tab, from the command line or by an agent, now show in open pages at once, without reloading. Pages also ask the server whether it converts media far less often: only while it cannot, while offline, while uploaded files wait to be imported, or while the import screen is open.

- Streamist is available under the MIT License. Settings show its version, and the server's when an installed app differs from it, and list the licenses of the open-source libraries it is built with. The CLI and the Windows app come with the licenses of the program that converts music on your computer.

- Library queries refuse a statement that writes even when it starts with WITH, such as `WITH x AS (SELECT 1) DELETE FROM tags`, instead of running it and rolling it back.

- A finished import can be removed from the import history, from the page, with `streamist job remove`, or by an agent with the `remove_job` tool. What it imported stays in the library; the files that failed to import are deleted, after the page asks.

- `streamist library usage` also counts the import history and sync history the library keeps, so that what grows can be found.

- Uploads and other requests no longer fail while the server is being updated. The web app and the CLI wait for the update, up to ten minutes, and send the request again; the web app says that it is waiting.

- Share playback and the last 50 track starts across devices, render recent music on Home, and resume on the requesting device when idle. Keep the latest 10,000 merge redirects.

## 0.2.1

## 0.2.0
