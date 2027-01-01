# @streamist/web

## 0.16.0

### Minor Changes

- On Windows and Android, the web app now offers a download for the native Streamist app under Settings → This device, with a dismissible link in the navigation sidebar. On Windows, the Import page also notes that the Windows app supports local transcoding.

### Patch Changes

- The `streamist` guide now explains how playback moves between devices and what profiles are for, including how to play different music on two devices with one account.

- The artwork on an album, artist or playlist page and the cover at the top of the home page now shrink while you hold them to open the menu, as the cards in lists do.

- On touch screens, swiping up or down from the seek bar no longer seeks in the track: it turns the page of the full player or closes it, as it does elsewhere. Only a tap or a sideways drag seeks, and the area around the seek bar and the volume slider that reacts to touch is smaller.

- Updated dependencies:
  - @streamist/client@0.16.0
  - @streamist/core@0.16.0
  - @streamist/player@0.16.0

## 0.15.0

### Minor Changes

- Every page now has ambient colors behind its top and in its header, from the first pixel scrolled: those of the album, artist or playlist that it shows, and elsewhere those of the current track, or the accent color when nothing is playing. They change slowly from one track to the next. Previously, the header of other pages turned plain before it took a color. The cover at the top of the home page fades into these colors instead of black.

- On narrow screens such as phones, tapping the track in the player bar now opens the full player instead of the album. The artwork and the album name in the full player lead to the album, and swiping up still opens the full player. On touch screens, a long press on the track in the player bar opens the menu of the track.

### Patch Changes

- A link can no longer send a signed-in user straight to another site through the sign-in of a third-party MCP client. When such a client sends an invalid authorization request, Streamist now shows the error page instead of returning to the client.

- When the text encoding of a CUE sheet is unclear, the importer now picks the one in which the sheet names the audio files that are actually there, and asks only if that does not settle it.

- On the search page, the header names the search, as in "Results for “jazz”", and appears once the search field is out of view.

- When multiple CUE sheets in a folder reference the same audio (such as `Disc.cue` and `Disc.tag.cue`), the importer now selects the one with the most index points (breaking ties by metadata count) and reports the others as skipped. Text encoding is prompted only if the selected CUE sheet's encoding is ambiguous. Previously, this either failed or imported the same recording twice when the audio existed in two formats.

- On touch screens, a submenu such as Add to playlist or Export files now shows the track, album, artist or playlist it applies to at its top, as the menu it was opened from does.

- On phones, a menu opened from the queue page of the full player no longer closes by itself, menus open and follow the finger with less flicker, and the full player no longer leaves a gap at the bottom when the browser hides its address bar.

- Updated dependencies:
  - @streamist/client@0.15.0
  - @streamist/core@0.15.0
  - @streamist/player@0.15.0

## 0.14.1

### Patch Changes

- The buttons on the right of the player bar are now in the order lyrics, Now Playing, queue, devices and volume, so that the two that open the side panel are next to each other and the devices are beside the volume. The volume icon is now as large as the icons beside it.

- Updated dependencies:
  - @streamist/client@0.14.1
  - @streamist/core@0.14.1
  - @streamist/player@0.14.1

## 0.14.0

### Minor Changes

- Album pages now display each disc's title and catalog number, and both can be edited in the album metadata dialog.

- Merging albums now lets you remap each source disc's number on the target album so two single-disc albums do not get combined onto disc 1. The merge dialog suggests unused disc numbers when track numbers conflict; the CLI accepts `streamist album merge SOURCE TARGET --disc 1:2`, and agents pass `discNumbers`. Each disc's title and catalog number move with it, and when both albums define metadata for the same disc number, missing fields are filled in rather than dropped. Files that finish importing after the merge, and tracks restored from the trash, get the remapped disc numbers too.

- Importing files from multiple albums at once now creates a separate album for each instead of combining all tracks into one. The Import page and `streamist upload` read album title and album artist tags from loose audio files (without a CUE sheet) and match lyrics files by track filename. Ambiguous companion files (artwork, rip logs, notes) are skipped when multiple albums are detected and reported so you can add them on each album's page. `streamist upload` also no longer silently skips unmatched lyrics files: single-album imports now attach them to the album.

### Patch Changes

- `streamist upload` and `streamist hash` now include loose audio files in a directory that are not referenced by its CUE sheets, matching the Import page (previously they were silently ignored). Alternate-format duplicates of audio referenced by a CUE sheet—such as `disc.flac` alongside `disc.wav`—are skipped and reported instead of being imported as a duplicate single-track file on the Import page. Rip logs, images, and other companion files are matched to the CUE sheet or audio file with the same filename stem (such as `Disc1.log` with `Disc1.cue`), even when importing multiple albums.

- The Import page now ignores empty artwork, logs, and notes (matching existing behavior for empty lyrics files) instead of failing the import.

- The play queue now shows the title and the playing indicator of the current track in the accent color, as track lists do, and the title keeps it while paused. Track lists without track numbers show the indicator on the artwork in the accent color too.

- Dialogs opened from album, artist, or playlist pages on narrow screens now left-align their text instead of centering it.

- The device name in the settings no longer shows whether this device is connected to your other devices, which read as if it were about the name. The device menu of the player still tells when it is not connected.

- Looking for updates in the apps now also reads the version of your server again, so the advice to update the server first goes away once you have done so. While the server is older than the update, you can check again from the settings.

- Artist and album merge previews are now requested with `POST`, like the other previews. Update the CLI and the apps along with the server: older ones can no longer preview a merge. An agent whose artist merge preview is refused now gets the reason.

- When the server is updated while Streamist is open in a browser or as an installed web app, the header and the settings now offer to reload the page, and it switches to the new version with the next link you follow. It does not switch by itself while music plays from that page, and waits until uploads are finished and edits are saved.

- Tracks that are still loading in the play queue now show a placeholder for their duration.

- The Japanese text now uses the same spelling and words throughout, such as ブラウザー and ビューアー with a long vowel like フォルダー, 取り込み for imports, and 中止 for stopping one.

- The playback quality setting and the `streamist` guide now say that tracks saved offline play from the saved copy, at the quality they were saved in, even when online.

- On narrow screens, the versions of the app and the server are now shown below the heading in the settings, instead of squeezing it.

- The button that gives up on an image or attachment that failed to upload is now called "Remove from the list" instead of "Dismiss".

- Updated dependencies:
  - @streamist/client@0.14.0
  - @streamist/core@0.14.0
  - @streamist/player@0.14.0

## 0.13.0

### Minor Changes

- The language of an album, a track or an artist now says that it is the language of its title or name, not of its lyrics: "Title language" and "Name language" in the edit dialogs, `titleLanguage` and `nameLanguage` for the CLI (`--set titleLanguage=ja`) and agents, and `title_language`, `title_language_from_album` and `name_language` in SQL queries. Commands and queries that use `language` have to be changed; what you have set is kept.

- Added two guides: `streamist` (covering what can be undone, user-only actions, apps, and updating—referenced in MCP server instructions so agents can answer questions about Streamist itself) and `metadata` (recommendations for album, track, and artist metadata including editions, sort names, release dates, and tags). Read them with `streamist guide streamist` and `streamist guide metadata`.

### Patch Changes

- A tab left open after signing in to another account in the same browser no longer sends its plays and uploads to that account. It reloads for the account that is signed in.

- The dialog that edits an artist calls the name "Name" instead of "Title".

- The play buttons of albums, artists, playlists and the Tracks page pause and resume while what they show is in the queue, instead of starting it over.

- Large text, such as the titles of albums and pages, is drawn with the display shapes of Inter and Gen Interface JP, which is updated to 0.9.0. The Japanese font is about a third as large to keep for offline use, and the list of licenses now includes it.

- Previous on the first track goes back to the track that played before the queue started over, and to the last track while repeating.

- A crafted sign-in link can no longer lead to another site after signing in.

- Adding albums no longer changes the albums for today on the home page. They are picked from the albums that were in the library at midnight.

- The queue in the side panel also shows the track playing now, and the queue shows how long each track is.

- Updated dependencies:
  - @streamist/client@0.13.0
  - @streamist/core@0.13.0
  - @streamist/player@0.13.0

## 0.12.1

### Patch Changes

- Changes to the display name, language, profiles, library policy, connected apps, sign-ins, passkeys, trash, and erased history show on other devices at once. What is being edited there is kept: for the library policy and the visibility of a profile, a notice says that something else was saved and offers to show it.

- Buttons that cannot be used no longer react to the pointer: back and forward in the title bar of an inactive window, a device that cannot play in the device menu, and permissions while they are being saved.

- The background of the page's header reaches its lower edge: a gap of 1px showed what scrolled behind it. In the Windows app, the logo, the buttons, and the title of the page are 1px higher in the title bar, where they looked low.

- Saving the visibility of a profile no longer overwrites what was saved on another device since the page was opened.

- A click on the lower edge of the player's buttons no longer seeks in the track. The area around the seek bar and the volume slider that reacts to the mouse is smaller, and on touch screens the buttons come before it.

- In the settings, a line separates "Members and invitations" from the account's form, and one ends each section of the apps that has an "Open in browser" button.

- In the Windows app, the back, forward, menu, and queue buttons in the title bar have the same color as the window's buttons. While the window is inactive, the whole title bar fades with those buttons: the logo, the title of the page, the status of the app, and the controls of Now Playing and the image viewer.

- Updated dependencies:
  - @streamist/client@0.12.1
  - @streamist/core@0.12.1
  - @streamist/player@0.12.1

## 0.12.0

### Minor Changes

- The page of all albums can be sorted by the date added, title, artist or release date, each in both directions, and the page of all playlists by title in both directions or by the last update. Each device remembers the choice. By artist, the albums of each are listed with the latest release first, and albums without a release date always come last among those sorted by it.

- The instance owner can back up the accounts and every library at any time, not only once a day: with "Back up now" on the Instance page, `streamist backups run`, or the `start_backup` agent tool. A backup cannot be started while another one runs, nor from 15 minutes before the daily one until 5 minutes after it.

- The home page shows two rows of albums picked at random from the whole library, in place of the first five tracks. They change every day, and a profile sees the same ones on all its devices.

- Playing a track from the search results, the recently played tracks on the home page or the player's history now continues with the rest of its album, instead of every other track found or listed. "Your tracks" on the home page continues with the rest of the library instead of stopping after five tracks. Tracks played from within a playlist are recorded in the playback history as played from that playlist.

### Patch Changes

- The menu of the playing track, and the dialogs opened from it, keep their track when the next one starts. Before, they switched to the track that had started: saving an edit wrote the title, lyrics and the rest to it, and adding to a playlist or deleting acted on it. When an agent asks for confirmation while the full player is open, its buttons can be pressed.

- Closing a dialog in which you edit a track, album or artist, or split an artist, asks before it discards your changes. So do going to another page and closing the page or the Windows app while such changes are not saved. In the Android app, the back button closes an open dialog instead of leaving the page behind it.

- The heading of the playback panel stays in one row with the page's header in a narrow window too, and with the window's buttons in the Windows app, whether the panel shows what is playing or the queue. So does the logo in the navigation on phones. The sidebar no longer slides away over an open playback panel when the window gets too narrow for it. In a low window only the links in the sidebar scroll, so the profile switcher is no longer behind the player.

- Merging an album while files for it are still being uploaded or converted no longer brings the merged album back with the files that finish later. Tracks, images and attachments go to the album that was kept, whose title and artwork stay as they are. Images added to an artist that is merged meanwhile go to the other artist too, instead of failing.

- The sign-in and registration pages show the passkey icon only on the button that uses a passkey, and the passkeys in Settings have the same icon. While a whole page loads, the logo pulses as it does when the apps start, instead of the spinning disc that also stands for tracks.

- The page's header is a little taller on large screens, so the logo in the sidebar no longer sits too close to the top, and the page's artwork in it is larger. The Windows app keeps both sizes, as the header is its title bar. The page's name in the header is larger everywhere.

- Merging an album shows the artist of each album you can merge it into, in the menu, in the search, and before you confirm, so albums with the same title can be told apart.

- While the navigation or the playback panel lies over the page on a small screen, the keyboard no longer reaches what is behind it. The focus moves into the panel as it opens and back as it closes, and Escape closes the navigation as it does the playback panel.

- The web app's pages, including the sign-in page, now ask search engines not to list them or follow their links.

- The sign-in page says what Streamist does: "Play your music anywhere." It no longer calls playback lossless, since music streams as compact Opus versions. In Japanese, its text breaks between phrases in browsers that support it. The descriptions of the installable web app and of the CLI package on npm are clearer too.

- Updated dependencies:
  - @streamist/client@0.12.0
  - @streamist/core@0.12.0
  - @streamist/player@0.12.0

## 0.11.0

### Minor Changes

- The Windows and Android apps no longer hold the whole library in memory, so that libraries of 100,000 tracks work on phones. The library is still on the device for browsing, searching and editing offline. After updating, the apps perform one full library sync from the server; downloaded offline music is preserved.

- The web app no longer loads the whole library, whatever its size. Offline, it shows the music saved on the device with its albums, artists and playlists, and editing needs a connection. The apps keep the whole library and offline editing.

- In large libraries, the web track list and search now fetch only the visible items from the server, so they load immediately without waiting for the full library.

- In large libraries, list, album, artist, and playlist pages as well as edit dialogs on the web now fetch only the data they display from the server, and playback starts without waiting for the entire library to load.

- Album, artist, and playlist pages now prefetch their data on link hover. Direct page loads (including lists and search results) no longer fetch data twice, and revisiting a page renders cached data immediately even after library changes.

- The trash, playback history, settings, imports, and instance pages now open without blocking on the server and immediately display cached data when revisited. Individual lists on the settings and instance pages that fail to load can be retried separately.

### Patch Changes

- The app now detects network reconnection within seconds regardless of how long the connection was lost, even when a VPN prevents the browser from reporting offline/online state changes.

- Menus of playlists and of albums or artists to merge into, when opened with the keyboard, focus their first item once it has loaded.

- Editing an album, artist, or track now fetches the latest data from the library instead of using cached list data. Splitting and merging now include all tracks in paginated collections, and lists that fail to refresh display a stale-data warning.

- "Export files" can be chosen again in the menus of albums, artists and playlists in lists.

- Exporting files is no longer offered while there is no connection, as the server prepares the files.

- Failed profile and name saves now display an error message, and lists on the settings pages, trash, and playback history that fail to load can be retried.

- Without a connection, the web app opens the music saved on the device at once, even when requests hang instead of failing, as they do behind a VPN.

- Library changes made on another device now update in every open browser tab, not just the first tab to receive the notification.

- The settings no longer say that browsers keep the whole library, or that the apps are a browser.

- A browser that opens Streamist while a new version is being deployed no longer remembers a script as missing, which could keep pages from loading afterwards.

- The image viewer now loads original images from a stable URL, so previously viewed images open from cache instead of being re-downloaded.

- Artist pages now immediately display the track count regardless of where they were navigated from, and render the exact number of album placeholders. The tags list does the same.

- Pages, search results, menus, and playback history now display loading placeholders, and failed page loads can be retried. Profile visibility can only be saved after its rules have finished loading.

- Artist and album pages no longer link to themselves: in their lists and track details, the page's own artist or album is plain text. On touch screens, tapping that name in a track row now plays the track.

- Loading placeholders for lists now match the layout and columns of the album, artist, playlist, and track rows they replace.

- Loading placeholders now appear in menus and align with track rows in lists and the playback queue. Forms indicate when they are not yet editable, and artists and profiles no longer display zero while counts are loading.

- Lists, pages, menus, and the player now invalidate cached data when the library changes while retaining displayed data if a refresh fails. Starting playback from a list no longer overwrites a list selected more recently.

- Opening Streamist from a link in another app or site no longer asks a signed-in user to sign in again.

- On small screens, the header shows an available app update as an icon, which no longer overlaps the Streamist logo.

- Updated dependencies:
  - @streamist/client@0.11.0
  - @streamist/core@0.11.0
  - @streamist/player@0.11.0

## 0.10.0

### Minor Changes

- The credits of an album or a track can be reordered with buttons or Alt and the arrow keys, and the editor shows the artist line that results.

- Library SQL queries return the text that joins each credit to the one before it (`credits.leading_join`) and whether a track's language comes from its album (`tracks.language_from_album`), so agents can edit credits and languages from query results without losing separators or overriding inherited values.

- Right-clicking a link to an album or artist opens the menu of that album or artist, wherever the link is: in a track list, on an album card, in the credits, or in the player. The link stays highlighted while its menu is open. In the browser, the menus also offer to open the page in a new tab and to copy its link, and right-clicking with Shift held opens the browser's own menu.

- Scrolling through timed lyrics no longer jumps back to the current line. The lyrics stay where you scrolled until you press "Sync lyrics", choose a line, scroll back toward the current line, or the music catches up, and they follow the music again when another track starts. The lines also have more space between them.

- An artist whose name holds several, such as "A feat. B", can be split: its credits are replaced in place by credits of each artist, after a preview that shows every artist line that would change. Use Split on the artist page, `streamist artist split`, or the agent tools `preview_artist_split` and `split_artist`. The browser fills in the artists it finds in the name, such as those joined by "&", "/" or "×" and singers given as "(CV. Actor)". Split is unavailable for an artist that no album or track credits.

- Artist pages link a character or group to its vocalists and vocalists to those they sing for. They also show the names that albums and tracks credit the artist by, in place of its aliases. Aliases stay in the edit dialog, which offers credited names that an import would not match to the artist.

- A guide explains how to query the library with SQL: the tables and columns, the limits, common mistakes and examples. Read it with `streamist guide queries`, or as an agent with `read_guide`. It replaces `streamist library query --schema` and the agent tool `get_library_schema`.

- Settings hold a library policy: how you want your library organized, in your own words. Agents read it before they edit, with `get_library_policy`, and can read guides such as the one on crediting artists with `read_guide`; only you can change it, in your browser. `streamist policy` and `streamist guide` print them.

- Credits have a vocalist role for those who sing without being named in the artist line, such as the voice actor of a character. Their tracks are listed and played on their artist page like those of a featured artist.

### Patch Changes

- On small screens, Now Playing shows which device is playing inside the device button at the top right, as it already did on large screens. Tapping the name opens the list of devices.

- Merging artists no longer leaves the artist credited twice on albums and tracks that credited both in the same role. One credit remains, with the credited name if either had one. The same goes for splitting an artist and for restoring items from the trash after a merge.

- The artists of the featured and recently played tracks on the home page link to their pages, and so do those in the listening history.

- Merging or splitting from a menu in search results or a list no longer leaves that page. Only the page of an album or artist that ceases to exist moves on to the one that replaced it, and trying to delete an artist that is still credited no longer leaves its page.

- Updated dependencies:
  - @streamist/client@0.10.0
  - @streamist/core@0.10.0
  - @streamist/player@0.10.0

## 0.9.0

### Minor Changes

- The CLI and agents can add, rename, move and delete the attachments of an album: `streamist attachment`, and the MCP tools `prepare_attachment_upload`, `finish_attachment_upload`, `update_attachment`, `move_attachment` and `delete_attachment`. `streamist upload` of a directory with a single import now sends the rip logs, notes and PDF booklets beside the music too.

- Search results can be narrowed to albums, artists, playlists or tracks.

- Albums keep files such as rip logs, notes and booklets in PDF as attachments. The ones that come with an import are attached to its album, and may be up to 200 MB instead of 1 MB; a library repair attaches those of earlier imports. Attachments are part of an album's export of originals, and deleting one keeps it in the trash for 30 days. `streamist download` and `streamist link` take attachment IDs and `--attachments`, and agents find attachments with `get_collection` and `query_library` and download them with `get_media_links`.

- Images and attachments being added show up in the list right away, each with its own progress, and can be cancelled. They upload two at a time without waiting for the conversion of the ones before, go on while you visit other pages, and one that fails says why and can be tried again without holding up the rest.

- Searching finds words in any order, such as an artist and then a title.

- Files can be dropped anywhere on the pages that manage images and attachments. The switch between grid and list is there only when there are images.

- An album's images and attachments are managed on one page, "Images and attachments" in the album's menu, at `/albums/<id>/files` instead of `/albums/<id>/images`. Files added there go to the images or, such as logs, notes and PDF booklets of up to 200 MB each, to the attachments, which can be downloaded, renamed, moved to another album or deleted. The album's page links to its attachments when it has any. A profile that only views the library can open the page to view and download.

- Music can be dropped anywhere on the import page. The box for it is lower, so that more of the imports are in view, and dropping files while a page takes none says why.

- The LRC files of an import are kept as attachments of its album, beside its logs and booklets, and can be downloaded again; until now they were stored where nothing showed them. A library repair attaches those of earlier imports. An album takes up to 500 attachments instead of 100, and an import may bring more. A CUE sheet is deleted with the last audio file it cuts, even when artwork from the same import stays.

### Patch Changes

- Buttons in lists that delete something for good, disconnect an app or sign a browser out turn to the warning color while hovered. The buttons of the image viewer are white again, and stay readable in the light theme.

- The thumb of the playback position and volume sliders is set off by a gap in the track instead of a dark ring, which stood out over the colors taken from the artwork.

- The copy of a library that agents query is deleted a day after its last query, so that it no longer keeps what was erased or a profile that is gone. Pages save the library on the device with less work.

- The open details of an import stay in step with the list of imports. They could still say that a file was being converted for some time after the import was done.

- Going back in the app no longer returns to the screen where you chose an account, nor to the pages of an account you signed out of.

- The page of images and attachments of an album shows one place to add files while it has neither, and both of its sections once it has something.

- More of what lies over the colors taken from the artwork goes with them: the menu button of an album, artist or playlist, the buttons in the header of every page, and the track of the playback position and volume sliders. The button that closes the full player on a large screen now shows that it is hovered.

- What is entered or chosen in a field has the same color everywhere. Below a label, as for the account in Settings and in the dialogs that edit tracks and albums, it was as pale as the label, and so was the button that chooses a folder to import.

- A device that has been paused for 15 minutes is no longer shown as the one that plays on your other devices. From then on, everything you do on another device, including skipping and changing the queue, happens on that device.

- Merging an album closes the dialog that asked for it. It stayed open over the album merged into, offering to merge that one into itself.

- Now Playing in the sidebar stays when the window gets narrower, instead of turning into the queue.

- The search page has a button that clears the search, takes the keyboard as soon as it is opened from the navigation on a computer, and lists a search as recent once one of its results is opened or played. Going back to it from a result shows the search as it was left.

- On a large screen, the button for devices in Now Playing is the first one and says where the music plays when that is another device. The button for more actions in Now Playing shows a background while hovered, like the others.

- Recent searches sit closer to their heading, the icons of the library repair menu line up with the names beside them, the button that changes an app's permissions is as wide as the list above it, and the buttons for an embedded CUE sheet that could not be read are smaller.

- The image viewer no longer stretches the image before into the shape of the next one while that loads. It shows a blurred preview of the next one instead.

- With a mouse, the menu button of a track shows only on the row under the pointer or in use. On touch screens, the cards of albums, artists and playlists leave its room to their titles: a long press opens the menu, and the page of each has it too.

- Tooltips that only repeated what is visible are gone: on the Streamist logo, the shade beside an open panel, artwork that opens larger, and buttons whose menu is open. On the Profiles page, names show one only where they are cut off, and the reason an album or track is shown or hidden no longer has a second one over it.

- Opening the search with `/` selects the last search, so that typing replaces it.

- Buttons over the colors taken from the artwork let them through while hovered instead of turning into a dark spot. In the Windows app, the button that closes the playback panel has the shape and colors of the window's buttons beside it, and its tooltip says that it closes the sidebar.

- Blurred previews of artwork that is not square now line up with the image that replaces them.

- The edges of the navigation and the playback panel are one sharp line again, and the line that shows while resizing them covers it exactly. The tooltip that opened below the window is gone.

- Recent searches are a list below the search field, walked with the arrow keys.

- Removing an upload while other finished uploads are turned into imports no longer stops the rest of them.

- A long file name no longer pushes the image and the buttons of the image viewer out of the window. In the Windows app, its title bar has only the name and a button to go back, and the details and tools are below the image.

- Updated dependencies:
  - @streamist/client@0.9.0
  - @streamist/core@0.9.0
  - @streamist/player@0.9.0

## 0.8.0

### Minor Changes

- After signing in to the Windows app, the browser shows a page that says whether it is connected. It no longer says so when you declined or something failed.

- When an app cannot be connected, a page says why and has details to copy into a report.

- The playback quality setting no longer has Auto, which always played the same 96 kbps stream as Data saver. The choices are now Standard (96 kbps), the default, and High (192 kbps); devices set to Auto use Standard.

- The player bar has a button that opens the full player on its lyrics, and the L key does the same. While the full player is open, L shows or hides the lyrics.

### Patch Changes

- A menu that a long press opens on a touch screen always slides in from the bottom.

- On phones, the main button of a page, such as Play all, is the first from the left, in line with what is below it.

- The setting for keyboard shortcuts is as wide as the ones above it.

- Long track lists scroll more smoothly.

- On phones, Now Playing no longer jumps while the cover is swiped sideways, closes with a pull down from anywhere on its first page again, and keeps the menus opened from it.

- Searching a large library shows its results much sooner, from the first letter on.

- Updated dependencies:
  - @streamist/client@0.8.0
  - @streamist/core@0.8.0
  - @streamist/player@0.8.0

## 0.7.0

### Minor Changes

- Timed lyrics in the LRC format follow the music: Now Playing highlights the line that is sung and keeps it in view, and a click on a line plays from there. Their time stamps are no longer shown as text.

- An `.lrc` file imported beside an audio file of the same name becomes the lyrics of its track, before those in its tags. Of the lyrics in the tags, timed ones (`SYNCEDLYRICS`) now go before plain ones.

- The edit form of a track loads lyrics from an LRC file.

- Settings can change what a connected CLI or agent may do, without connecting it again: open its permissions under Connected apps. The change applies at once. Only a browser signed in to Streamist can make it, so no app or agent can give itself more.

### Patch Changes

- In Now Playing on a large screen, the button of the open view keeps its icon readable while the pointer is on it.

- Now Playing has rounded corners at the top while it slides up or down, so that it reads as a sheet over the page.

- The page's scrollbar is hidden while a sheet or a dialog is over the page, also while the sheet slides, and it no longer shows up for a moment when Now Playing or a side panel closes.

- The page's header is lower, with only the name and the artwork of the page in it, and the logo and the playback panel's heading beside it have the same height. Phones keep theirs.

- Coming back from Now Playing no longer freezes the app when the queue has thousands of tracks. The same went for the playback history.

- Where the apps leave something to the browser, a link opens the right page there: managing passkeys, changing what connected apps can do, emptying the trash and erasing the playback history.

- The page's header no longer has a link to import music, which the sidebar has already.

- The image viewer fits phones: the name and the details of the image have the full width at the top, the zoom and export buttons are in a bar at the bottom, and the image reaches the sides of the screen.

- Updated dependencies:
  - @streamist/client@0.7.0
  - @streamist/core@0.7.0
  - @streamist/player@0.7.0

## 0.6.0

### Minor Changes

- Tracks follow each other without a gap, as live albums and mixes need. The next track is fetched before the current one ends. In Safari on iPhone a short gap remains. Settings → This device → Gapless playback turns it off.

- A long press on a track, album, artist, or playlist opens its menu. What you press gives way until the menu is there.

- On a touch screen, menus come up from the bottom of the screen, with the name of what they act on. Pull one down or tap beside it to close it. In the Android app, the back button closes an open menu first.

- Volume normalization turns loud music down so that songs play at a similar volume, using the loudness measured at import. It is off by default: turn it on in Settings → This device → Volume normalization, by album, by track, or on auto, which goes by album while an album plays in order.

- Streamist remembers what you played: every play on every device, with when it was and how long you listened, also while offline. The new Playback history page, linked from Settings and from the player's recent activity, lists it and erases one play, a period or everything. Each profile has a history of its own, and it keeps a track's name after the track is deleted.

  Agents and the CLI can query it as the SQL tables `plays` and `track_plays`, with play counts, skips and when a track was last played, if you allow them to see your playback history when they connect. Those connected already do not see it until they connect again. Erasing takes a browser signed in to Streamist.

- See what an album merge or an edit of many tracks would do before it happens. In the CLI, `streamist track batch-update` and `streamist album merge` take `--dry-run`, and `album merge` shows the same summary before it asks. It names what would be lost too, such as discs whose number is taken and artists that nothing credits any more. If the library changes while you decide, the merge stops instead of going ahead.

  Agents get the same with the tools `preview_batch_update` and `preview_album_merge`. They must preview an album merge before they can make it, as with artists.

  A managed profile can no longer preview artist merges, which showed names that it hides. It never could make them.

- Search is less particular about how you type. Accents, upper and lower case, full-width and half-width letters, spaces and punctuation no longer matter, so "beyonce" finds "Beyoncé" and "acdc" finds "AC/DC". Sort names are searched too. What is written like your search comes first. The fields that choose an artist, album, playlist or tag work the same way.

  Japanese can also be found by its reading: こもれび finds 木漏れ日, hiragana and katakana count as the same, and so do the forms of a kanji, such as 髙橋 and 高橋. What may only be read like your search is listed last. If a name is not found by its reading, enter the reading as its sort name.

  Edits of many tracks chosen by a search, from the CLI or an agent, are as strict as before: they do not follow these new matches, and change only tracks with that text in the title or an artist name. To change what a search found, give its track IDs.

### Patch Changes

- Agents that ask what plays also learn since when it is paused, whether the playing device is reconnecting, and whether anything has changed since they last asked.

- Track lists show the tags a track has through its album before its own. An album's page still shows them once, above its tracks.

- Artists show how many tracks credit them in any role, on the track or on its album, so composers and producers no longer appear with 0 tracks. An artist's page also lists the albums that credit them as something other than the album's artist.

- When you connect an app or the CLI, the name field starts with the name of its device.

- The page of an artist or playlist without an image starts with its name instead of a large generated picture.

- A right click on the header of an album, artist, or playlist, or on the track at the top of the home page, opens its menu. Right-clicking selected text in a track list offers to copy it again.

- The home page follows what plays: the track at its top changes with the player, also in the apps for Windows and Android and while the connection is lost.

- The recently added albums on the home page are all there from the start, rather than one first and the rest a moment later.

- Screen readers are told that a page is loading only while it is, rather than all the time.

- A managed profile, which can only view the library, is no longer offered changes that never worked there: editing, merging, deleting and artwork in the menus of albums and artists, managing images from the image viewer, and reordering the tracks of a playlist.

- On a touch screen, the menu button of a track takes taps over the whole height of its row, so that just missing it no longer plays the track.

- A menu opens beside its button where neither above nor below has room for all of it, instead of running off the screen.

- On small screens, the header, the player bar, and the navigation bar are opaque, so their colors no longer flicker as artwork scrolls behind them.

- Shift with Enter plays the album, artist, or playlist that has the focus in a grid, which Enter alone opens.

- Music plays on when the connection to the server is lost, and the player's buttons keep working. Once the connection is back, your other devices see what plays, and it only stops if one of them has started to play meanwhile.

- On smaller screens, where the playback panel lies over the page, following a link in it closes the panel.

- On a small screen, a swipe up from the navigation bar at the bottom opens the full player, as one from the player bar above it does.

- Changes no longer go missing on a device when two tabs save the library at the same time.

- A right click on an album, artist, or playlist no longer lights up its menu button, or keeps the buttons of its card shown. A menu that is open closes when you right-click elsewhere, instead of staying behind the browser's own menu.

- The search page works from the keyboard. The down arrow goes from the search field to the results, the arrow keys walk from the albums, artists, and playlists on to the tracks, and the up arrow leads back to the field. Escape clears the search, and pressed again goes back to the page you came from. A cleared search no longer comes back when you reload the page.

- Typing on a search page that was opened by a tag link or reloaded no longer jumps back to the search it was opened with.

- The sign-in page is shown in the language of the device, also in the Android app and after somebody used Streamist in another language there. The page that asks to connect an app is shown in the language of your account.

- An import of more than 256 files can be finished: it takes as many as may be uploaded for it, 2,000.

- Titles, names and other texts are tidied as they are saved: names become one line, characters that nobody sees go, and accents and voicing marks join their letters. Full-width spaces in the tags of a file stay as they are.

- A long grid of albums, artists, or playlists no longer trembles near its end, which showed most on phones.

- In the apps, media keys and the system's media controls now steer whichever device is playing. Play and pause used to start this device's own track for a moment and never reached the other device. On Android, Previous goes back to the previous track, and Next works with gapless playback off. Other devices see a seek made with the system's controls at once, and the Windows taskbar button always shows whether music plays.

- Disc and track numbers go up to 999, a tempo up to 9,999 BPM, and an artist has at most 200 other names. What is past that already stays as it is.

- Scrollbars on touch screens are thinner and closer to the edge, like the system's own.

- Rows in the grids of albums, artists, and playlists are only as high as their titles need, which brings more of them on a phone's screen. When you choose what a profile shows, albums and playlists no longer jump while you scroll.

- An artist that nothing credits any more is deleted when you edit the last credit away, unless you gave them a description, sort name, alias, or image, or something in the trash credits them. The library check reports the artists left over from before, and a repair deletes them.

- Opening the artwork of an album, artist, or playlist shows its other images too, with a button that leads to managing them.

- Updated dependencies:
  - @streamist/client@0.6.0
  - @streamist/core@0.6.0
  - @streamist/player@0.6.0

## 0.5.0

### Minor Changes

- `streamist login` works over SSH: approve the sign-in in a browser on any computer and paste the code it shows into the terminal. `--code` does the same where the CLI cannot tell, such as in a container. The server must be updated too.

  On Linux without a Secret Service, such as most servers and containers, the CLI now keeps the sign-in in a file that only your user can read, and says so. It used to be kept where it could disappear when the connection ended. Sign in once more there after updating.

### Patch Changes

- The Windows app no longer prints, reloads or searches the page with the browser's keyboard shortcuts. Going back and forward with Alt and the arrow keys still works. Right-clicking selected text there offers just to copy it, and right-clicking an artist or album in a track row opens the track's menu.

  The player bar keeps its line spacing and height while music plays on another device; a long title then takes one line.

- Settings show this device's theme, accent color, qualities, name and shortcuts as soon as the page appears, and the image page and the volume open as you left them.

- The trash, the state of the backups, the licenses and the page that connects an app show their content as soon as they appear, without loading it first.

- Pressing Enter connects an app on the page that asks for its permissions, and creates or saves a profile. Connecting an app and searching also work before the page's scripts have loaded or without them, signing in then keeps the way back to where it started, and confirming a suggestion of an input method no longer adds an unfinished alias.

- The player bar and Now Playing show what plays, on which device and what comes next as soon as the page appears, instead of joining it a moment later. Controls used before the page has connected to your other devices take effect once it has.

- Menus show their shortcut keys smaller and lighter at the right edge, apart from the arrow of a submenu, and hide them on touch screens. The app's connect screen shows the Streamist logo and looks like the sign-in page, whose tilted bars now run off both sides of their panel and stay clear of the text in a low window. Many saved accounts scroll in a list of their own there, so that the server address stays in view.

- Settings lists your tags, and Search shows its results, as soon as the page appears, also when the library is large. A playlist, album or artist whose tracks are still loading no longer plays only some of them.

- Updated dependencies:
  - @streamist/client@0.5.0
  - @streamist/core@0.5.0

## 0.4.0

### Minor Changes

- MCP uploads take files up to the 2 GiB upload limit: prepare_import_upload and prepare_image_upload answer with a URL for each 64 MiB part of a large file, finish_import_upload and finish_image_upload take the parts' ETags, and renew_upload_urls signs URLs that expired again. The files of an import may be uploaded in any order, as committing binds audio to the FILE lines of its CUE sheet by name, so the upload tools no longer ask for a CUE binding, a kind or a media type, which the file name gives. Images uploaded without a name take their file name without its extension, as the CLI already did. A SHA-256 given only when finishing an upload is now checked against the file as well, not only one given when preparing it.

### Patch Changes

- The CLI and MCP tools can act as a managed profile. `--profile NAME`, `STREAMIST_PROFILE` or `streamist profile use NAME` choose one for the CLI, and the MCP tools that read the library or control playback take a `profile` argument and say which profile answered; both act as the owner otherwise. `list_profiles` also returns the profile tools use by default, and `streamist profile list` marks it.

- Swiping sideways past the end of the profile's item type tabs no longer goes back a page.

- Pulling down at the top of a page in the browser no longer reloads it and stops what is playing.

- The page's scrollbar ends above the mobile navigation and player instead of running under them, and it stays at the page's edge when the queue panel lies over the page; it moves aside only when the page makes room for the panel.

- Merge suggests the albums or artists with the closest names first, aliases included, and the search for other targets lists every album or artist.

- Playing a track of a multi-disc album queues the whole album, and Shuffle on the Tracks page starts from a random track. Each performer in an artist line links to its own page, and credits that share a role can have their own separator. Edit dialogs no longer close on an outside click; a new contributor starts empty; artist and album fields keep a newly created name, settle an exact match on Tab, and offer options for their current value when reopened. The image viewer goes to the previous or next image with the arrow keys and shows originals again, artwork that fails to load keeps its colors, the release date field no longer logs a pattern error, search keeps its query when you come back to it, and settings changed in one tab apply in the others.

- The language can follow each device: new accounts, and accounts set to "Same as this device", show the language the browser or app asks for, and pages before signing in do too. Languages are stored as en or ja; the CLI and agents accept auto as well.

- Signing in with a passkey while connecting an app or the CLI now continues to the authorization instead of failing with a navigation error.

- Japanese titles on album, artist and playlist pages, in Now Playing and on Home break between phrases instead of in the middle of words (in Chromium browsers and the apps), also when the interface is in English.

- Each profile plays on its own: pages and devices using different profiles of one account no longer share one queue, player and device list or control each other's playback. The owner, as the CLI and agents act, keeps the playback session it had.

- MCP and WebMCP tools describe their arguments where the name and type leave the meaning open, such as baseRevision, artist credits, release dates, playback commands, CUE bindings and the IDs other tools list, so agents fill them in without guessing. The upload tools also tell agents to send the best files at hand as they are, since Streamist keeps the originals and makes its own streaming copies and image sizes.

- Scrolling past the end of the queue in the wide Now Playing view no longer scrolls anything behind it.

- Drop compatibility with earlier releases: the server, apps and CLI must be updated together. Apps signed in before per-account device keys sign in again, and browsers signed in before session IDs sign in again. The server no longer serves the library-only bootstrap answer or /media/variant links, and the transcoder accepts only batch and inspect jobs.

- Track titles only play when you click the title itself, not the empty space beside it; on touch screens, tapping anywhere on a track row plays it. The play queue and history behave the same way and link each artist. Album pages link each of the album's artists, and the side navigation no longer scrolls the page behind it.

- A new or renamed profile needs a name no other profile has, whatever its case, and a managed profile cannot be named "owner", which stands for the owner's profile in the CLI and agent tools. Profiles that already share a name keep it.

- Albums, tracks and artists can carry the language their names are written in, such as ja or zh-Hant. The edit dialogs, the CLI (--set language=ja) and agents set it; a track left unset follows its album, and anything unset is still guessed from its text. Titles use it to break lines and choose glyphs.

- Updated dependencies:
  - @streamist/client@0.4.0
  - @streamist/core@0.4.0

## 0.3.0

### Minor Changes

- The CLI and agents can do what the app does with a library. Both can delete albums, artists, tracks, playlists and images, merge albums, rename and move images, retry an import, manage profiles and what each sees, check and repair the library, read its usage, and change the account's name and language. The CLI also manages tags, and agents can import music over MCP. An agent in a page asks before it deletes, merges or repairs.

  Removing an import from the history no longer fails when it imported every file.

- Settings show how to connect an AI agent: the address of the MCP server, and how to install the command line and sign in.

- An album shows larger artwork, its release date as precisely as it is known, how many tracks it has and how long it plays, and a description that can be selected. A track row's hover and selection let the glow of an album or artist show through. Recently added fills a row at any width, and the headings of search results and imports match the others.

- Closing the page or the app while music is being uploaded, or while files wait for their upload, asks first.

- The instance owner can see how the daily backups went: the Instance page shows the latest run, when the last complete one finished and when the next is due, and warns when a backup failed, missed a library, or has not finished for two days. `streamist backups` and the `get_backup_status` agent tool tell the same, and the command exits with 1 when the latest backup was incomplete.

- Exporting an encoded image now uses its largest rendered rendition instead of the 640 px preview. Offline storage now lets each device choose its saved audio quality (96 kbps or 192 kbps) and maximum artwork width (640, 960, or 1600 px), avoiding caching 2560/4096 px images offline.

- Images open in a full-screen viewer from the image manager and from album, artist, and playlist artwork. It shows the original at its full resolution when the browser can display it (the largest encoded image until then, or when it cannot), zooms with the wheel, pinch, double-click, or keys, pans by dragging or with the arrow keys, and steps through an item's images with [ and ]. Focus rings around artwork now follow its shape.

- Prefetch artwork for the current and neighboring tracks, pass multiple sizes up to 640 px to the browser Media Session, and convert AVIF artwork client-side to JPEG for Windows system media controls so thumbnails display reliably without the Windows AV1 extension.

- Fields that pick an album, an artist, a tag, or a merge target are searchable comboboxes, and the album and artist fields can create what is typed. Menus offer the five most recently changed playlists; the rest are in a dialog that searches them, previews the chosen one, and creates a new playlist with the tracks in it.

- Credits now support editing and preserving per-credit display names (`creditedAs`): the credit editor exposes a "Credited as" field, playback views show `creditedAs`, and merging artists keeps the source artist's name as `creditedAs` by default (with an option to turn it off in the UI, CLI, and MCP). Artists can now edit their aliases in the UI, and imports match unique aliases against existing artists while keeping the tag's wording in `creditedAs`. Merged albums and artists also record redirects so old album and artist URLs redirect to the target.

- Track details show the CUE sheet a track was cut from, with a button to export it, and the image viewer and image manager show the original image's file name and size. The public library now carries the CUE sheet of a track's source file and an image's own source file.

- Every dialog has a header with a larger title and a close button, which stays in place while the dialog scrolls. Labels in dialog detail cards are quieter, and a few small uppercase headings are gone. Scroll containers no longer lose their top padding to the overlay scrollbar.

- Artist pages now separate Albums, Appears on, Tracks, and Credits (with role labels), and playing an artist plays their albums and performing tracks without non-performing credits. Track details open in a read-only panel with linked credits, album, release date, tags, comment, and lyrics, with an Edit button to switch to the form. Album pages show non-performing album credits beneath the hero.

- F opens and closes the full player, and while it is open the keyboard focus stays inside it and returns where it was when it closes. A track, a queue or history row, a recent track and a collection keep their highlight while a dialog opened from their menu is open, instead of only while a control in it has the focus.

- The full player is redesigned. On wide screens it is a stage to leave on: large artwork whose controls fade away when idle, with lyrics, credits, the original file, and the queue a toggle away. On phones it has three pages (now playing, lyrics and details, queue) with a shared mini player that swipes between tracks, and swiping down on its top bar closes it from any page. Scroll areas in it use a thin overlay scrollbar, shown on touch screens only while scrolling, and credits in the side panel link to their artists.

- Ingesting and refreshing media now records original technical metadata on source files: audio codec, lossless flag, sample rate, bit depth, channels, and bitrate; and image original dimensions (uncapped), format, bit depth, color format, color space, and alpha. Image management displays original resolution and specs, and Track Details shows original audio specs.

- Playback controls use new icons from Iconaut, with a proper icon for repeating one track in place of a drawn "1".

- The files chosen for an import are all stored before the first is uploaded. After Streamist is closed, the upload goes on the next time it opens, and an import is made only once all its files are there, so that no album is imported with gaps. Uploads also keep going while other pages are shown.

- Streamist can be used from the keyboard. Everything that takes the focus shows the same ring, in a color that stays readable whatever the accent color. Arrow keys walk track lists, album grids, the queue, and menus with their submenus, and a menu or dialog hands the focus back when it closes. Single keys control playback and open search and the queue; `?` lists them, and Settings turns them off.

- Pages of a library of thousands of tracks open quickly and no longer run the server out of memory. The server sends only what a page shows, and the app opens the rest from this device and fetches only what changed since.

- Playing from the tracks page or an artist plays the whole list, however large the library: devices share only which list plays, and each builds it from its own library. The CLI and the MCP server report the playing context instead of every queued track, and list the queue a page at a time with `streamist playback queue` and the `get_playback_queue` tool.

- Add library check and repair UI in Settings (with live progress, persisted last-check summary, and local repair on Windows native), weekly scheduled dry-run library checks, a "Reload library" cache reset button in Settings, and automatic recovery when the native `offline.db` SQLite database is corrupt.

- Streamist is available under the MIT License. Settings show its version, and the server's when an installed app differs from it, and list the licenses of the open-source libraries it is built with. The CLI and the Windows app come with the licenses of the program that converts music on your computer.

- Editing an album uses a wide dialog that fits its credits. The first credit no longer shows a join it cannot have, and the only primary artist cannot be removed. The tag field suggests matching tags as you type, to choose with the arrow keys and Enter, and Enter in an empty field saves. An edit shows at once and is sent in the background, and Save says when it is still saving.

- An import that waits for a computer to convert it can be handed to the server or removed: in the import history, with `streamist job cloud` and `streamist job remove`, or by an agent.

- Encode a compact 40-byte Oklab DCT spatial placeholder (`v1:<base64url>`) alongside each uploaded image and decode it into a blurred loading backdrop in the web and native apps, falling back to palette gradients for older images.

- Scrollbars throughout the app are thin thumbs over the content instead of native bars that take a strip of the layout. The page's own thumb runs beside the content, below the header, above the player bar, and left of an open side panel; panels, menus, and dialogs get theirs too, clear of sticky tabs. With a mouse they always show; on touch screens only while scrolling.

- The play queue is rebuilt around entries. Playing a track from the middle of a list now continues with the tracks after it, the same track can be queued twice, turning shuffle off restores the original order, "Play next" and "Add to queue" play before the rest of the list, a track that cannot play is skipped, and when the queue finishes it returns to its first track, ready to play again. Remote queue edits name the entry they mean, so they no longer hit a neighbour. Dragging the volume slider of another device no longer snaps back.

- The player bar leads to the playing track's album, and its artist to the artist; a swipe up still opens the full player. Moving to the next or previous track slides the player bar and the full player as a swipe does. The switcher of profiles and a connected app's permissions stay marked while their menu is open. "." opens the menu of what has the focus, and a menu's items take the key shown beside them, such as N for Play next.

- Audio variants now expose their variant id and bitrateKbps, Track.audioUrl is replaced by shared variant selection helpers, and Track.sourceFile shares the core PublicSourceFile type. Track Details displays each variant's bitrate when recorded.

- Albums now offer 'Move tags to tracks' (and CLI/MCP equivalents) to copy chosen album tags onto every track on the album and remove them from the album in one atomic step. MCP (batch_update_tracks) and CLI (streamist track batch-update) now support editing multiple tracks at once by ID or search query, including adding or removing tags, setting genre or release date, and replacing credits.

- In track lists, the playing track shows bouncing bars, play buttons show their tooltip, and Tab skips the title, which only repeats the play button. Playlist tracks move up or down with Alt and an arrow key, from their handle or anywhere in their row.

- Deleting a track, album, artist, playlist, image or tag now moves it to the trash, where it stays with its files for 30 days. Restore it from the new Trash page, with `streamist trash restore`, or with the `restore_trash` tool; a track whose album was deleted after it comes back once the album does. Only the website can empty the trash or delete something from it right away: the new `library:purge` permission is never granted to apps, the CLI or agents.

- Download the originals a deletion in the trash still holds as one ZIP, to rescue files that cannot be restored: from the Trash page, with `streamist trash download`, or with the `get_trash_originals` tool. The Trash page also shows how many days each deletion has left and sorts by when it was deleted, when it goes for good, size or name. The actions in the rows of Settings and the Trash page are now icon buttons, named by their tooltips.

- Artwork objects now carry their image id and structured renditions (src, width, height) instead of a fixed default src or srcset string, so artist hero backgrounds, exports, offline storage, and media sessions each pick the right size directly.

### Patch Changes

- Instances no longer serve `/.well-known/assetlinks.json` or the Android App Link sign-in page: the Android app returns from sign-in through its own scheme, which works with any instance. `STREAMIST_ANDROID_PACKAGE` and `STREAMIST_ANDROID_CERT_SHA256` are no longer read.

- Open the current track’s actions with the period key in Now Playing unless the device picker or a specific item has focus.

- Polish web UI and Japanese translations: add accent color presets, unify the default accent across light and dark themes, raise accent text contrast on raised surfaces, improve slider touch targets and accessibility, fix narrow sidebar profile truncation and mobile drawer alignment, and refine Japanese typography and copy.

- Album, artist and playlist cards have a menu button, which also opens from the keyboard's menu key, and Tab no longer stops at their title, which links where the artwork does. Icon buttons show their name when the pointer or the keyboard rests on them. On a small screen the profile switcher no longer hides behind the navigation bar, settings rows keep their icon beside their first lines, and the AI agent settings say more plainly what each way to connect is for.

- Align settings row layouts, icons, and actions across desktop and mobile, and combine library repair into a single menu button when local conversion is available.

- Fixed comboboxes staying open after selecting an option with the mouse inside a label, and wrapped interpolated user text in `<Trans>` elements.

- Connected apps take two lines each: the app's site follows its name, and a colored chip says how far it reaches (full access, read only, or the areas it reaches). Tapping the chip lists what it may do in each area.

- Playback starts at full volume on a device where the volume was never saved, instead of at 72%.

- Deleting an album deletes its tracks with it, as the dialog says, instead of failing for every album that has any, and no longer ends on an error page. When a confirmed action fails, its dialog now says why.

- Keep the page background and scrollbar aligned as the playback sidebar opens and closes.

- Imports take up to 48 pictures embedded in each audio file, such as the back cover and the disc, instead of only the front cover. Each is kept as an original you can download. The import history says when a file embeds more.

- The error page says what happened in plain words: a page that is not there, one you may not open, no connection, or a failure of the server, each with its own icon and the next steps, including going back. The status stays in small print for reports, without the server's untranslated message.

- Open pages ask the server less often while a library is being imported, and back off when it refuses or fails to answer. An account may now make 500,000 requests a day instead of 50,000, so that a day of importing no longer locks it out.

- When the playing track's artwork, title, artist or album changes, the system media controls and the Windows and Android players show the change without restarting the track.

- Signing out now asks for confirmation first, and the buttons to switch accounts and sign out line up with space between them.

- Lists of albums, artists, playlists and tracks fill the screen from the first moment, also on a large one, where they began with six covers.

- Keep Up next and swipe previews in sync with repeat and shuffle across devices. Manual skips leave repeat one and resume repeat all.

- Stop automatically redownloading offline copies on sync, startup, or settings changes. Offline downloads now run only on explicit save actions, and Settings provides an explicit redownload action when saved tracks differ from the chosen audio quality or artwork size.

- The import screen keeps showing its imports while the app starts, instead of emptying the list for a moment.

- Open pages hear from the server, through the connection that carries playback, when an import moves on, and show it at once instead of asking every few seconds. A page without that connection still asks as before.

- The link to the instance page in the settings is now highlighted when it has keyboard focus, and its text is no longer selected by accident.

- The import history keeps the names of files that were deleted afterwards, says how many more files a job has in your language, and no longer shows jobs you discarded. The CLI lists an album's tracks in disc and track order.

- Load session, profiles, playback and library together on startup while retaining offline access and compatibility with existing clients.

- Audio files with an embedded CUE sheet tag (Vorbis Comment, APEv2, ID3v2, or MP4) are now split into tracks automatically during import. When an embedded CUE sheet's text encoding is unclear or it cannot be read, the import pauses so you can choose its encoding or retry ignoring the CUE sheet.

- CUE sheets with comments, nonstandard commands such as COMPOSER, or other FILE types can be imported, as can EAC's sheets for separate files with gaps appended. Audio before the first track, such as a hidden track, is now kept at the start of that track.

- Changes to your library made elsewhere, such as on another device, in another tab, from the command line or by an agent, now show in open pages at once, without reloading. Pages also ask the server whether it converts media far less often: only while it cannot, while offline, while uploaded files wait to be imported, or while the import screen is open.

- Long track lists scroll smoothly. Each row no longer carries its closed edit and confirmation dialogs, which in a large library held a choice of every album.

- Show Play again next for the current track and anchor the Now Playing shortcut menu to its actions button.

- An image added to an album, artist or playlist is converted where this device converts imports, instead of always on the server.

- A managed profile now only views the library: the server refuses edits, deletions, playlists, profile changes, trash restores, repairs, job actions and uploads made through it, and the web app no longer offers to create playlists or import music there. Each browser page keeps the profile it opened with, so switching profiles in another tab no longer moves its requests, and an upload finishes in the profile it started in.

- The apps show the system's right-click menu only on text fields and selected text, where it offers copy and paste, instead of browser actions everywhere.

- Play music in the Windows app again: it opened no streamed track. A device that cannot start playing after a switch now shows as paused to your other devices, and the device menu highlights this device while another tab plays.

- The divider of the playback panel now slides with the panel when it opens or closes, instead of appearing and disappearing at the panel's open edge.

- Signed-in pages open again: rendering them on the server failed with an internal error.

- Menu shortcuts sit centred in their own column, apart from submenu chevrons, and items that open a submenu have shortcuts too (L to add to a playlist, X to export, M to merge). Dialog headers and actions stay in place while a long dialog scrolls. Arrow keys, Page Up/Down, and Home/End move across an album's discs as one list and stop at its ends instead of scrolling the page. The player's artist link and settings links show a full focus ring. Keyboard shortcuts keep working while a tooltip shows, and . opens the menu of a focused card in album, artist, and playlist grids. Hidden file pickers no longer take a stop in the Tab order.

- A finished import can be removed from the import history, from the page, with `streamist job remove`, or by an agent with the `remove_job` tool. What it imported stays in the library; the files that failed to import are deleted, after the page asks.

- Pages render as they will look from the start: the import screen lists its imports and whether the server converts media, the settings and instance screens show sign-ins, storage use, members and the agent addresses, search works before the app finishes loading, the profile switcher shows, and dates read in your language and time zone.

- Settings gain a Library section with the size of your originals and converted files and how many albums, tracks, artists, and playlists you have. Offline and storage now share one section that shows what this device holds and how much space is left.

- A browser that signs in again replaces its earlier session instead of being listed twice. Settings list this browser first, then the others by when they were last used, and show the list as the page opens.

- Improve artwork loading placeholders with directional oklab gradients and expanded swatch washes.

- Artists, albums and playlists keep the same order when a page finishes loading, and four albums no longer show larger than more do. Library lists and search use more of a wide screen. The import history drops its second heading, says when it is empty, lets you select file names, and lists a job's files plainly. Playlists say when there are none, the profile list includes your own profile, and invitations without a username say so.

- Statuses keep the same colors everywhere and in both themes: done, in progress, informational, and failed. Completed imports no longer take the accent color, and the in-progress color is readable in the light theme.

- Status colors follow a palette that stays apart for red–green color vision: success is a bluish green, danger a vermilion, and information a violet blue. Opening the details of an import that cannot be read shows why under its row.

- Use the account language on first render so Japanese pages start with the correct font.

- Albums number their tracks and playlists their places, in a column wide enough for every number. Other track lists show no number: the artwork plays the track, and shows which one plays now, as the number of a numbered list does. The playing track's row is tinted and its title takes the accent color.

- The import screen no longer fails with an update loop that kept asking the server whether it converts media, and the profile manager shows the owner profile with the same picture as the profile switcher.

- The import history shows a job as partly completed when some of its files failed, and a click anywhere on a job's row outside its text opens or closes its files. The buttons of the upload queue are icons that stay in place, so a double click on Pause no longer removes the upload.

- Files can be uploaded from the web app and the native apps again. The pages' security policy blocked both the checksum of a file and its upload, and the bucket refused uploads from the native apps.

- Settings keep the storage used up to date as the library changes, here or on another device, instead of offering a refresh button that also reloaded every list on the page.

- Uploads and other requests no longer fail while the server is being updated. The web app and the CLI wait for the update, up to ten minutes, and send the request again; the web app says that it is waiting.

- Share playback and the last 50 track starts across devices, render recent music on Home, and resume on the requesting device when idle. Keep the latest 10,000 merge redirects.

- Updated dependencies:
  - @streamist/client@0.3.0
  - @streamist/core@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies:
  - @streamist/client@0.2.1
  - @streamist/core@0.2.1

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
  - @streamist/client@0.2.0
  - @streamist/core@0.2.0
