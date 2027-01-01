# @streamist/native

## 0.16.0

## 0.15.0

### Minor Changes

- On Android, tapping the media notification now opens the app on the album of the track it shows, also when the track plays on another device.

### Patch Changes

- The Android app no longer crashes in the background when the artwork of a track finishes loading while Android does not let the app run in the foreground, for example while another device plays.

- The Android app no longer forgets that you are signed in after the phone has slept. Previously, it could keep using an expired access token, delete the saved sign-in when the server refused it, and show the server selection at the next start.

## 0.14.1

## 0.14.0

## 0.13.0

### Minor Changes

- The language of an album, a track or an artist now says that it is the language of its title or name, not of its lyrics: "Title language" and "Name language" in the edit dialogs, `titleLanguage` and `nameLanguage` for the CLI (`--set titleLanguage=ja`) and agents, and `title_language`, `title_language_from_album` and `name_language` in SQL queries. Commands and queries that use `language` have to be changed; what you have set is kept.

### Patch Changes

- The dialog that edits an artist calls the name "Name" instead of "Title".

- The play buttons of albums, artists, playlists and the Tracks page pause and resume while what they show is in the queue, instead of starting it over.

- Large text, such as the titles of albums and pages, is drawn with the display shapes of Inter and Gen Interface JP, which is updated to 0.9.0. The Japanese font is about a third as large to keep for offline use, and the list of licenses now includes it.

- Previous on the first track goes back to the track that played before the queue started over, and to the last track while repeating.

- Adding albums no longer changes the albums for today on the home page. They are picked from the albums that were in the library at midnight.

- The queue in the side panel also shows the track playing now, and the queue shows how long each track is.

## 0.12.1

### Patch Changes

- Changes to the display name, language, profiles, library policy, connected apps, sign-ins, passkeys, trash, and erased history show on other devices at once. What is being edited there is kept: for the library policy and the visibility of a profile, a notice says that something else was saved and offers to show it.

- Buttons that cannot be used no longer react to the pointer: back and forward in the title bar of an inactive window, a device that cannot play in the device menu, and permissions while they are being saved.

- The background of the page's header reaches its lower edge: a gap of 1px showed what scrolled behind it. In the Windows app, the logo, the buttons, and the title of the page are 1px higher in the title bar, where they looked low.

- Saving the visibility of a profile no longer overwrites what was saved on another device since the page was opened.

- A click on the lower edge of the player's buttons no longer seeks in the track. The area around the seek bar and the volume slider that reacts to the mouse is smaller, and on touch screens the buttons come before it.

- In the settings, a line separates "Members and invitations" from the account's form, and one ends each section of the apps that has an "Open in browser" button.

- In the Windows app, the back, forward, menu, and queue buttons in the title bar have the same color as the window's buttons. While the window is inactive, the whole title bar fades with those buttons: the logo, the title of the page, the status of the app, and the controls of Now Playing and the image viewer.

- The Windows app keeps its data, including the music saved offline, in `%LOCALAPPDATA%\app.streamist.player\data` instead of `%APPDATA%`, which Windows can synchronize between PCs. The first start after the update moves what is there. A folder that you chose for the saved music stays where it is.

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

- The sign-in page says what Streamist does: "Play your music anywhere." It no longer calls playback lossless, since music streams as compact Opus versions. In Japanese, its text breaks between phrases in browsers that support it. The descriptions of the installable web app and of the CLI package on npm are clearer too.

## 0.11.0

### Minor Changes

- The Windows and Android apps no longer hold the whole library in memory, so that libraries of 100,000 tracks work on phones. The library is still on the device for browsing, searching and editing offline. After updating, the apps perform one full library sync from the server; downloaded offline music is preserved.

- Album, artist, and playlist pages now prefetch their data on link hover. Direct page loads (including lists and search results) no longer fetch data twice, and revisiting a page renders cached data immediately even after library changes.

- The trash, playback history, settings, imports, and instance pages now open without blocking on the server and immediately display cached data when revisited. Individual lists on the settings and instance pages that fail to load can be retried separately.

### Patch Changes

- The Android app now forwards request bodies (such as metadata edits) from the WebView instead of dropping them and causing the server to reject requests.

- The Windows and Android apps show the Streamist logo while they start, instead of an empty window.

- The native apps now cache loaded images on disk across restarts, so covers and scans open faster and use less data. Signing out clears the cache. On Android, large scans that time out after 30 seconds now load on retry.

- The image viewer now loads original images from a stable URL, so previously viewed images open from cache instead of being re-downloaded.

- Artist pages now immediately display the track count regardless of where they were navigated from, and render the exact number of album placeholders. The tags list does the same.

- Artist and album pages no longer link to themselves: in their lists and track details, the page's own artist or album is plain text. On touch screens, tapping that name in a track row now plays the track.

- The Windows and Android apps now keep a log of errors to help find the cause of a problem. Windows writes it to `%LOCALAPPDATA%\app.streamist.player\logs`, up to about 2 MB, and Android to the system log under the tag `streamist`.

## 0.10.0

## 0.9.0

### Minor Changes

- Search results can be narrowed to albums, artists, playlists or tracks.

- Images and attachments being added show up in the list right away, each with its own progress, and can be cancelled. They upload two at a time without waiting for the conversion of the ones before, go on while you visit other pages, and one that fails says why and can be tried again without holding up the rest.

- Searching finds words in any order, such as an artist and then a title.

- Files can be dropped anywhere on the pages that manage images and attachments. The switch between grid and list is there only when there are images.

- An album's images and attachments are managed on one page, "Images and attachments" in the album's menu, at `/albums/<id>/files` instead of `/albums/<id>/images`. Files added there go to the images or, such as logs, notes and PDF booklets of up to 200 MB each, to the attachments, which can be downloaded, renamed, moved to another album or deleted. The album's page links to its attachments when it has any. A profile that only views the library can open the page to view and download.

- Music can be dropped anywhere on the import page. The box for it is lower, so that more of the imports are in view, and dropping files while a page takes none says why.

- The title of the window on Windows, as the taskbar shows it, names the track that plays.

- F11 and Alt+Enter show the Windows app on the full screen, without the buttons of the window.

- The LRC files of an import are kept as attachments of its album, beside its logs and booklets, and can be downloaded again; until now they were stored where nothing showed them. A library repair attaches those of earlier imports. An album takes up to 500 attachments instead of 100, and an import may bring more. A CUE sheet is deleted with the last audio file it cuts, even when artwork from the same import stays.

### Patch Changes

- In the Windows app, the window's buttons stay in view above dialogs, and the window drags by the whole width of its title bar while a dialog or a sidebar is open.

- Buttons in lists that delete something for good, disconnect an app or sign a browser out turn to the warning color while hovered. The buttons of the image viewer are white again, and stay readable in the light theme.

- The thumb of the playback position and volume sliders is set off by a gap in the track instead of a dark ring, which stood out over the colors taken from the artwork.

- The open details of an import stay in step with the list of imports. They could still say that a file was being converted for some time after the import was done.

- The app follows the language of the device again when the account is set to. On Windows it was always in English, and after a start without a connection it could be on Android too.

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

- The edges of the navigation and the playback panel are one sharp line again, and the line that shows while resizing them covers it exactly. The tooltip that opened below the window is gone.

- Recent searches are a list below the search field, walked with the arrow keys.

- Removing an upload while other finished uploads are turned into imports no longer stops the rest of them.

- A long file name no longer pushes the image and the buttons of the image viewer out of the window. In the Windows app, its title bar has only the name and a button to go back, and the details and tools are below the image.

- Files can be dropped on the pages of the Windows app, and the tracks of a playlist can be reordered by dragging them there.

## 0.8.0

### Minor Changes

- After signing in to the Windows app, the browser shows a page that says whether it is connected. It no longer says so when you declined or something failed.

- The playback quality setting no longer has Auto, which always played the same 96 kbps stream as Data saver. The choices are now Standard (96 kbps), the default, and High (192 kbps); devices set to Auto use Standard.

- The player bar has a button that opens the full player on its lyrics, and the L key does the same. While the full player is open, L shows or hides the lyrics.

### Patch Changes

- A menu that a long press opens on a touch screen always slides in from the bottom.

- On phones, the main button of a page, such as Play all, is the first from the left, in line with what is below it.

- The setting for keyboard shortcuts is as wide as the ones above it.

- Long track lists scroll more smoothly.

- On Android, links to websites, such as GitHub and your own instance, open in the browser.

- On Windows, pages no longer stop and jump while they are scrolled with a fast mouse wheel.

- On phones, Now Playing no longer jumps while the cover is swiped sideways, closes with a pull down from anywhere on its first page again, and keeps the menus opened from it.

- Searching a large library shows its results much sooner, from the first letter on.

## 0.7.0

### Minor Changes

- The Windows app has no separate title bar anymore: the page's header is the title bar, with buttons to go back and forward, and the colors of the sidebar and the artwork reach the top of the window. The window's own buttons, its snap layouts and its menu work as before.

- Timed lyrics in the LRC format follow the music: Now Playing highlights the line that is sung and keeps it in view, and a click on a line plays from there. Their time stamps are no longer shown as text.

- An `.lrc` file imported beside an audio file of the same name becomes the lyrics of its track, before those in its tags. Of the lyrics in the tags, timed ones (`SYNCEDLYRICS`) now go before plain ones.

- The edit form of a track loads lyrics from an LRC file.

### Patch Changes

- In Now Playing on a large screen, the button of the open view keeps its icon readable while the pointer is on it.

- Now Playing has rounded corners at the top while it slides up or down, so that it reads as a sheet over the page.

- The page's scrollbar is hidden while a sheet or a dialog is over the page, also while the sheet slides, and it no longer shows up for a moment when Now Playing or a side panel closes.

- The page's header is lower, with only the name and the artwork of the page in it, and the logo and the playback panel's heading beside it have the same height. Phones keep theirs.

- Coming back from Now Playing no longer freezes the app when the queue has thousands of tracks. The same went for the playback history.

- Where the apps leave something to the browser, a link opens the right page there: managing passkeys, changing what connected apps can do, emptying the trash and erasing the playback history.

- The page's header no longer has a link to import music, which the sidebar has already.

- On Windows, the start of a track is no longer lost on audio outputs that take a moment to wake up, such as USB DACs. After a longer pause, music starts a little later instead.

- The image viewer fits phones: the name and the details of the image have the full width at the top, the zoom and export buttons are in a bar at the bottom, and the image reaches the sides of the screen.

## 0.6.0

### Minor Changes

- The Android app updates itself: it says when a new version is out, and Settings → About Streamist installs it.

- Dismissing the media notification on Android stops the music that plays on this device; it comes back when you open Streamist or play again. Closing the app while music is paused no longer leaves the notification behind.

- On Android, a track is fetched ahead as a whole, so it plays on when the connection is lost for a while, and one that has played recently plays again without a download. Up to 500 MB is kept for this, and signing out removes it. A track that cannot play is now skipped instead of leaving playback stopped. The app needs Android 14 or later.

- The list of outputs that Android opens from its media controls has your other devices that run Streamist. Choosing one sends the music there, from where it stands.

- On Android, music plays on after you close the app: the next tracks follow, your other devices can control it, and what you listened to reaches your history. Opening the app again shows what plays. When a headset resumes music after the app has ended, all of this works as well, without opening the app.

- Tracks follow each other without a gap, as live albums and mixes need. The next track is fetched before the current one ends. In Safari on iPhone a short gap remains. Settings → This device → Gapless playback turns it off.

- A long press on a track, album, artist, or playlist opens its menu. What you press gives way until the menu is there.

- On a touch screen, menus come up from the bottom of the screen, with the name of what they act on. Pull one down or tap beside it to close it. In the Android app, the back button closes an open menu first.

- In the apps for Windows and Android, music no longer depends on the page that the window shows: it plays on without a break while the page reloads, and the position and the queue stay with it. Opening another account or profile stops the music, and the other devices of the first one see it paused where it stopped.

- Volume normalization turns loud music down so that songs play at a similar volume, using the loudness measured at import. It is off by default: turn it on in Settings → This device → Volume normalization, by album, by track, or on auto, which goes by album while an album plays in order.

- While another of your devices plays, the media controls of Windows and the media notification of Android show what plays there and on which device, which Android names where it shows the output. They play, pause, skip and seek there, and on Android the volume keys change its volume. Choosing this phone in the list of outputs that Android opens there brings the music to it.

- Streamist remembers what you played: every play on every device, with when it was and how long you listened, also while offline. The new Playback history page, linked from Settings and from the player's recent activity, lists it and erases one play, a period or everything. Each profile has a history of its own, and it keeps a track's name after the track is deleted.

  Agents and the CLI can query it as the SQL tables `plays` and `track_plays`, with play counts, skips and when a track was last played, if you allow them to see your playback history when they connect. Those connected already do not see it until they connect again. Erasing takes a browser signed in to Streamist.

- The apps fetch the next three tracks while music plays, so it goes on through a longer loss of the connection. On a mobile connection it is only the next one. This also works with gapless playback off.

- See what an album merge or an edit of many tracks would do before it happens. In the CLI, `streamist track batch-update` and `streamist album merge` take `--dry-run`, and `album merge` shows the same summary before it asks. It names what would be lost too, such as discs whose number is taken and artists that nothing credits any more. If the library changes while you decide, the merge stops instead of going ahead.

  Agents get the same with the tools `preview_batch_update` and `preview_album_merge`. They must preview an album merge before they can make it, as with artists.

  A managed profile can no longer preview artist merges, which showed names that it hides. It never could make them.

- The apps go by the name of your computer or phone in the list of playing devices, until you rename them in Settings. They also suggest that name when you sign in.

- Search is less particular about how you type. Accents, upper and lower case, full-width and half-width letters, spaces and punctuation no longer matter, so "beyonce" finds "Beyoncé" and "acdc" finds "AC/DC". Sort names are searched too. What is written like your search comes first. The fields that choose an artist, album, playlist or tag work the same way.

  Japanese can also be found by its reading: こもれび finds 木漏れ日, hiragana and katakana count as the same, and so do the forms of a kanji, such as 髙橋 and 高橋. What may only be read like your search is listed last. If a name is not found by its reading, enter the reading as its sort name.

  Edits of many tracks chosen by a search, from the CLI or an agent, are as strict as before: they do not follow these new matches, and change only tracks with that text in the title or an artist name. To change what a search found, give its track IDs.

- Settings → This device now says what happens when you close the app. On Android, music can stop when you swipe the app away instead of playing on. On Windows, closing the window can leave Streamist in the notification area, where music, uploads and conversions go on, and its icon plays, pauses, skips and quits.

- The Windows app updates itself: it says when a new version is out, and Settings → About Streamist installs it with one click. The portable app says so too and links to the download. Running a newer installer over an older version no longer suggests uninstalling it first.

- On Windows, a track is fetched ahead as a whole, so it plays on when the connection is lost for a while, and one that has played recently plays again without a download. Up to 1 GB is kept for this, and signing out removes it.

- The app for Windows connects through the proxy that is set in Windows. Playback on other devices also uses a proxy that is set in the environment variables, as the rest of the app already did.

### Patch Changes

- Track lists show the tags a track has through its album before its own. An album's page still shows them once, above its tracks.

- On Android, music pauses during calls and goes on after them, and pauses when another app plays or headphones are unplugged. After the app was closed, the play button of a headset resumes the last track where it stopped, and it plays on when you open the app.

- The back button of Android goes back in Streamist instead of leaving it, also after you closed the app while music played and opened it again.

- The Android app no longer freezes when you open a link to a website.

- The Android app no longer shows the system's scrollbar beside Streamist's own while the page scrolls.

- Artists show how many tracks credit them in any role, on the track or on its album, so composers and producers no longer appear with 0 tracks. An artist's page also lists the albums that credit them as something other than the album's artist.

- The page of an artist or playlist without an image starts with its name instead of a large generated picture.

- A right click on the header of an album, artist, or playlist, or on the track at the top of the home page, opens its menu. Right-clicking selected text in a track list offers to copy it again.

- The home page follows what plays: the track at its top changes with the player, also in the apps for Windows and Android and while the connection is lost.

- Before anybody signed in, the icon in the notification area and the buttons of the Windows taskbar are in the language of Windows instead of English.

- Screen readers are told that a page is loading only while it is, rather than all the time.

- A managed profile, which can only view the library, is no longer offered changes that never worked there: editing, merging, deleting and artwork in the menus of albums and artists, managing images from the image viewer, and reordering the tracks of a playlist.

- On a touch screen, the menu button of a track takes taps over the whole height of its row, so that just missing it no longer plays the track.

- A menu opens beside its button where neither above nor below has room for all of it, instead of running off the screen.

- On small screens, the header, the player bar, and the navigation bar are opaque, so their colors no longer flicker as artwork scrolls behind them.

- Shift with Enter plays the album, artist, or playlist that has the focus in a grid, which Enter alone opens.

- Music plays on when the connection to the server is lost, and the player's buttons keep working. Once the connection is back, your other devices see what plays, and it only stops if one of them has started to play meanwhile.

- On smaller screens, where the playback panel lies over the page, following a link in it closes the panel.

- On a small screen, a swipe up from the navigation bar at the bottom opens the full player, as one from the player bar above it does.

- A right click on an album, artist, or playlist no longer lights up its menu button, or keeps the buttons of its card shown. A menu that is open closes when you right-click elsewhere, instead of staying behind the browser's own menu.

- The search page works from the keyboard. The down arrow goes from the search field to the results, the arrow keys walk from the albums, artists, and playlists on to the tracks, and the up arrow leads back to the field. Escape clears the search, and pressed again goes back to the page you came from. A cleared search no longer comes back when you reload the page.

- Typing on a search page that was opened by a tag link or reloaded no longer jumps back to the search it was opened with.

- The sign-in page is shown in the language of the device, also in the Android app and after somebody used Streamist in another language there. The page that asks to connect an app is shown in the language of your account.

- - An app, CLI or agent that is signed out just as it renews its sign-in now stays signed out.
  - Files left over from a retried or repaired import are deleted again, and a repair no longer converts the same file each time it runs.
  - An import that the server works on again after a retry or a repair gets its full number of automatic restarts.
  - Checking and repairing a large library, opening the playback history, importing many files, and removing saved tracks in the apps are much faster.

- A long grid of albums, artists, or playlists no longer trembles near its end, which showed most on phones.

- Music no longer stops when you only look at your other accounts in the apps for Windows and Android. It stops once you open another one.

- In the apps, media keys and the system's media controls now steer whichever device is playing. Play and pause used to start this device's own track for a moment and never reached the other device. On Android, Previous goes back to the previous track, and Next works with gapless playback off. Other devices see a seek made with the system's controls at once, and the Windows taskbar button always shows whether music plays.

- Scrollbars on touch screens are thinner and closer to the edge, like the system's own.

- Rows in the grids of albums, artists, and playlists are only as high as their titles need, which brings more of them on a phone's screen. When you choose what a profile shows, albums and playlists no longer jump while you scroll.

- An artist that nothing credits any more is deleted when you edit the last credit away, unless you gave them a description, sort name, alias, or image, or something in the trash credits them. The library check reports the artists left over from before, and a repair deletes them.

- Opening the artwork of an album, artist, or playlist shows its other images too, with a button that leads to managing them.

- The Windows media controls show the artwork of the playing track, also after skipping to the next or previous one.

## 0.5.0

### Patch Changes

- The Windows app no longer prints, reloads or searches the page with the browser's keyboard shortcuts. Going back and forward with Alt and the arrow keys still works. Right-clicking selected text there offers just to copy it, and right-clicking an artist or album in a track row opens the track's menu.

  The player bar keeps its line spacing and height while music plays on another device; a long title then takes one line.

- Menus show their shortcut keys smaller and lighter at the right edge, apart from the arrow of a submenu, and hide them on touch screens. The app's connect screen shows the Streamist logo and looks like the sign-in page, whose tilted bars now run off both sides of their panel and stay clear of the text in a low window. Many saved accounts scroll in a list of their own there, so that the server address stays in view.

## 0.4.0

### Patch Changes

- The CLI and MCP tools can act as a managed profile. `--profile NAME`, `STREAMIST_PROFILE` or `streamist profile use NAME` choose one for the CLI, and the MCP tools that read the library or control playback take a `profile` argument and say which profile answered; both act as the owner otherwise. `list_profiles` also returns the profile tools use by default, and `streamist profile list` marks it.

- Fix the Android app closing immediately on launch, and its first page failing to load with a connection error.

- DPoP also accepts and advertises ML-DSA-44, ML-DSA-87, and ES512, and the Windows and Android apps can generate keys for them with balanced preference order (ML-DSA-65, ML-DSA-87, ML-DSA-44, ES384, ES512, ES256).

- DPoP accepts ML-DSA-65 and ES384 in addition to ES256 and RS256, and Device Bound Session Credentials also offer and accept ES384. On a new sign-in, the Windows and Android apps discover the server's supported DPoP algorithms and create a dedicated per-account key preferring hardware-backed ML-DSA-65, ES384, then ES256 before non-exportable OS software keys. A sign-in saved before the apps had their own DPoP key, or whose key the keystore has lost, is ended on the server and the app asks to sign in again.

- Playing a track of a multi-disc album queues the whole album, and Shuffle on the Tracks page starts from a random track. Each performer in an artist line links to its own page, and credits that share a role can have their own separator. Edit dialogs no longer close on an outside click; a new contributor starts empty; artist and album fields keep a newly created name, settle an exact match on Tab, and offer options for their current value when reopened. The image viewer goes to the previous or next image with the arrow keys and shows originals again, artwork that fails to load keeps its colors, the release date field no longer logs a pattern error, search keeps its query when you come back to it, and settings changed in one tab apply in the others.

- The server field of the app accepts a bare domain such as `streamist.example.com` and connects to it over HTTPS.

- Each profile plays on its own: pages and devices using different profiles of one account no longer share one queue, player and device list or control each other's playback. The owner, as the CLI and agents act, keeps the playback session it had.

- Drop compatibility with earlier releases: the server, apps and CLI must be updated together. Apps signed in before per-account device keys sign in again, and browsers signed in before session IDs sign in again. The server no longer serves the library-only bootstrap answer or /media/variant links, and the transcoder accepts only batch and inspect jobs.

- A new or renamed profile needs a name no other profile has, whatever its case, and a managed profile cannot be named "owner", which stands for the owner's profile in the CLI and agent tools. Profiles that already share a name keep it.

- The token endpoint accepts DPoP proofs (RFC 9449), and the Windows and Android apps sign each token exchange and renewal with a non-exportable device key kept in the platform's keystore: a copied refresh token cannot be renewed without that key. Clients that send no proof, such as the CLI, work as before.

## 0.3.0

### Minor Changes

- Settings show how to connect an AI agent: the address of the MCP server, and how to install the command line and sign in.

- An album shows larger artwork, its release date as precisely as it is known, how many tracks it has and how long it plays, and a description that can be selected. A track row's hover and selection let the glow of an album or artist show through. Recently added fills a row at any width, and the headings of search results and imports match the others.

- Closing the page or the app while music is being uploaded, or while files wait for their upload, asks first.

- Exporting an encoded image now uses its largest rendered rendition instead of the 640 px preview. Offline storage now lets each device choose its saved audio quality (96 kbps or 192 kbps) and maximum artwork width (640, 960, or 1600 px), avoiding caching 2560/4096 px images offline.

- Images open in a full-screen viewer from the image manager and from album, artist, and playlist artwork. It shows the original at its full resolution when the browser can display it (the largest encoded image until then, or when it cannot), zooms with the wheel, pinch, double-click, or keys, pans by dragging or with the arrow keys, and steps through an item's images with [ and ]. Focus rings around artwork now follow its shape.

- Prefetch artwork for the current and neighboring tracks, pass multiple sizes up to 640 px to the browser Media Session, and convert AVIF artwork client-side to JPEG for Windows system media controls so thumbnails display reliably without the Windows AV1 extension.

- Fields that pick an album, an artist, a tag, or a merge target are searchable comboboxes, and the album and artist fields can create what is typed. Menus offer the five most recently changed playlists; the rest are in a dialog that searches them, previews the chosen one, and creates a new playlist with the tracks in it.

- The Windows app ships the transcoder and can convert imports on the computer instead of on the server, as Settings let you choose. It keeps the originals it uploads until they are converted, goes on after a restart, and takes audio longer than four hours.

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

- On Windows, the music saved offline can be kept in another folder, for example on another drive. Changing it in Settings moves what is already saved. While that drive is missing, music is streamed and nothing is forgotten.

- Encode a compact 40-byte Oklab DCT spatial placeholder (`v1:<base64url>`) alongside each uploaded image and decode it into a blurred loading backdrop in the web and native apps, falling back to palette gradients for older images.

- Scrollbars throughout the app are thin thumbs over the content instead of native bars that take a strip of the layout. The page's own thumb runs beside the content, below the header, above the player bar, and left of an open side panel; panels, menus, and dialogs get theirs too, clear of sticky tabs. With a mouse they always show; on touch screens only while scrolling.

- The play queue is rebuilt around entries. Playing a track from the middle of a list now continues with the tracks after it, the same track can be queued twice, turning shuffle off restores the original order, "Play next" and "Add to queue" play before the rest of the list, a track that cannot play is skipped, and when the queue finishes it returns to its first track, ready to play again. Remote queue edits name the entry they mean, so they no longer hit a neighbour. Dragging the volume slider of another device no longer snaps back.

- The player bar leads to the playing track's album, and its artist to the artist; a swipe up still opens the full player. Moving to the next or previous track slides the player bar and the full player as a swipe does. The switcher of profiles and a connected app's permissions stay marked while their menu is open. "." opens the menu of what has the focus, and a menu's items take the key shown beside them, such as N for Play next.

- Audio variants now expose their variant id and bitrateKbps, Track.audioUrl is replaced by shared variant selection helpers, and Track.sourceFile shares the core PublicSourceFile type. Track Details displays each variant's bitrate when recorded.

- Albums now offer 'Move tags to tracks' (and CLI/MCP equivalents) to copy chosen album tags onto every track on the album and remove them from the album in one atomic step. MCP (batch_update_tracks) and CLI (streamist track batch-update) now support editing multiple tracks at once by ID or search query, including adding or removing tags, setting genre or release date, and replacing credits.

- In track lists, the playing track shows bouncing bars, play buttons show their tooltip, and Tab skips the title, which only repeats the play button. Playlist tracks move up or down with Alt and an arrow key, from their handle or anywhere in their row.

- Artwork objects now carry their image id and structured renditions (src, width, height) instead of a fixed default src or srcset string, so artist hero backgrounds, exports, offline storage, and media sessions each pick the right size directly.

### Patch Changes

- Open the current track’s actions with the period key in Now Playing unless the device picker or a specific item has focus.

- Album, artist and playlist cards have a menu button, which also opens from the keyboard's menu key, and Tab no longer stops at their title, which links where the artwork does. Icon buttons show their name when the pointer or the keyboard rests on them. On a small screen the profile switcher no longer hides behind the navigation bar, settings rows keep their icon beside their first lines, and the AI agent settings say more plainly what each way to connect is for.

- Fixed comboboxes staying open after selecting an option with the mouse inside a label, and wrapped interpolated user text in `<Trans>` elements.

- The native apps now connect to your other devices, so playback can be seen, controlled and moved between them.

- Playback starts at full volume on a device where the volume was never saved, instead of at 72%.

- Keep the page background and scrollbar aligned as the playback sidebar opens and closes.

- When the playing track's artwork, title, artist or album changes, the system media controls and the Windows and Android players show the change without restarting the track.

- Lists of albums, artists, playlists and tracks fill the screen from the first moment, also on a large one, where they began with six covers.

- Stop automatically redownloading offline copies on sync, startup, or settings changes. Offline downloads now run only on explicit save actions, and Settings provides an explicit redownload action when saved tracks differ from the chosen audio quality or artwork size.

- Load session, profiles, playback and library together on startup while retaining offline access and compatibility with existing clients.

- Audio files with an embedded CUE sheet tag (Vorbis Comment, APEv2, ID3v2, or MP4) are now split into tracks automatically during import. When an embedded CUE sheet's text encoding is unclear or it cannot be read, the import pauses so you can choose its encoding or retry ignoring the CUE sheet.

- Long track lists scroll smoothly. Each row no longer carries its closed edit and confirmation dialogs, which in a large library held a choice of every album.

- Show Play again next for the current track and anchor the Now Playing shortcut menu to its actions button.

- An image added to an album, artist or playlist is converted where this device converts imports, instead of always on the server.

- The apps show the system's right-click menu only on text fields and selected text, where it offers copy and paste, instead of browser actions everywhere.

- Play music in the Windows app again: it opened no streamed track. A device that cannot start playing after a switch now shows as paused to your other devices, and the device menu highlights this device while another tab plays.

- Menu shortcuts sit centred in their own column, apart from submenu chevrons, and items that open a submenu have shortcuts too (L to add to a playlist, X to export, M to merge). Dialog headers and actions stay in place while a long dialog scrolls. Arrow keys, Page Up/Down, and Home/End move across an album's discs as one list and stop at its ends instead of scrolling the page. The player's artist link and settings links show a full focus ring. Keyboard shortcuts keep working while a tooltip shows, and . opens the menu of a focused card in album, artist, and playlist grids. Hidden file pickers no longer take a stop in the Tab order.

- Improve artwork loading placeholders with directional oklab gradients and expanded swatch washes.

- Use the account language on first render so Japanese pages start with the correct font.

- Albums number their tracks and playlists their places, in a column wide enough for every number. Other track lists show no number: the artwork plays the track, and shows which one plays now, as the number of a numbered list does. The playing track's row is tinted and its title takes the accent color.

- Files can be uploaded from the web app and the native apps again. The pages' security policy blocked both the checksum of a file and its upload, and the bucket refused uploads from the native apps.

- The Windows app shows the playing track's artwork in the system media controls.

## 0.2.1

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
