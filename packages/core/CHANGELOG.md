# @streamist/core

## 0.3.0

### Minor Changes

- The CLI and agents can do what the app does with a library. Both can delete albums, artists, tracks, playlists and images, merge albums, rename and move images, retry an import, manage profiles and what each sees, check and repair the library, read its usage, and change the account's name and language. The CLI also manages tags, and agents can import music over MCP. An agent in a page asks before it deletes, merges or repairs.

  Removing an import from the history no longer fails when it imported every file.

- The instance owner can see how the daily backups went: the Instance page shows the latest run, when the last complete one finished and when the next is due, and warns when a backup failed, missed a library, or has not finished for two days. `streamist backups` and the `get_backup_status` agent tool tell the same, and the command exits with 1 when the latest backup was incomplete.

- Images are now rendered at 80, 160, 320, 640, 960, 1600, 2560 and 4096 pixels wide, so every screen gets a size close to what it shows. Repairing the library (`streamist library repair`, or the `repair_library` tool) renders images of the old sizes again from their originals on the server and deletes the old files; check reports how many are left.

- Pages of a library of thousands of tracks open quickly and no longer run the server out of memory. The server sends only what a page shows, and the app opens the rest from this device and fetches only what changed since.

- Agents can answer questions about the library with one read-only SQL query through the new `query_library` tool (its tables come from `get_library_schema`), and so can you with `streamist library query`. Queries read tables of tracks, albums, artists, credits, tags and playlists that hold only what your profile shows, kept apart from the library so that a slow query cannot hold up playback or sync.

- Download the originals a deletion in the trash still holds as one ZIP, to rescue files that cannot be restored: from the Trash page, with `streamist trash download`, or with the `get_trash_originals` tool. The Trash page also shows how many days each deletion has left and sorts by when it was deleted, when it goes for good, size or name. The actions in the rows of Settings and the Trash page are now icon buttons, named by their tooltips.

- Deleting a track, album, artist, playlist, image or tag now moves it to the trash, where it stays with its files for 30 days. Restore it from the new Trash page, with `streamist trash restore`, or with the `restore_trash` tool; a track whose album was deleted after it comes back once the album does. Only the website can empty the trash or delete something from it right away: the new `library:purge` permission is never granted to apps, the CLI or agents.

### Patch Changes

- Deleting an album deletes its tracks with it, as the dialog says, instead of failing for every album that has any, and no longer ends on an error page. When a confirmed action fails, its dialog now says why.

- Imports take up to 48 pictures embedded in each audio file, such as the back cover and the disc, instead of only the front cover. Each is kept as an original you can download. The import history says when a file embeds more.

- Importing a CUE sheet with an empty value such as `PERFORMER ""` no longer fails with a server error. The empty value counts as missing, so the track takes the album's performer.

- Checking a library now looks at every file in storage and every finished import, not just the latest 500 of each, so a check that finds nothing means nothing is missing. It also takes far fewer requests to storage. `streamist library check` and `repair` say when an older server checked only part of the library.

- Open pages hear from the server, through the connection that carries playback, when an import moves on, and show it at once instead of asking every few seconds. A page without that connection still asks as before.

- The import history keeps the names of files that were deleted afterwards, says how many more files a job has in your language, and no longer shows jobs you discarded. The CLI lists an album's tracks in disc and track order.

- CUE sheets with comments, nonstandard commands such as COMPOSER, or other FILE types can be imported, as can EAC's sheets for separate files with gaps appended. Audio before the first track, such as a hidden track, is now kept at the start of that track.

- Changes to your library made elsewhere, such as on another device, in another tab, from the command line or by an agent, now show in open pages at once, without reloading. Pages also ask the server whether it converts media far less often: only while it cannot, while offline, while uploaded files wait to be imported, or while the import screen is open.

- Streamist is available under the MIT License. Settings show its version, and the server's when an installed app differs from it, and list the licenses of the open-source libraries it is built with. The CLI and the Windows app come with the licenses of the program that converts music on your computer.

- A finished import can be removed from the import history, from the page, with `streamist job remove`, or by an agent with the `remove_job` tool. What it imported stays in the library; the files that failed to import are deleted, after the page asks.

- `streamist library usage` also counts the import history and sync history the library keeps, so that what grows can be found.

- Uploads and other requests no longer fail while the server is being updated. The web app and the CLI wait for the update, up to ten minutes, and send the request again; the web app says that it is waiting.

## 0.2.1

## 0.2.0
