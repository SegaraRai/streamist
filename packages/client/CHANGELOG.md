# @streamist/client

## 0.3.0

### Patch Changes

- Pages of a library of thousands of tracks open quickly and no longer run the server out of memory. The server sends only what a page shows, and the app opens the rest from this device and fetches only what changed since.

- A managed profile now only views the library: the server refuses edits, deletions, playlists, profile changes, trash restores, repairs, job actions and uploads made through it, and the web app no longer offers to create playlists or import music there. Each browser page keeps the profile it opened with, so switching profiles in another tab no longer moves its requests, and an upload finishes in the profile it started in.

- Play music in the Windows app again: it opened no streamed track. A device that cannot start playing after a switch now shows as paused to your other devices, and the device menu highlights this device while another tab plays.

- Uploads and other requests no longer fail while the server is being updated. The web app and the CLI wait for the update, up to ten minutes, and send the request again; the web app says that it is waiting.

- Updated dependencies:
  - @streamist/core@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.2.1

## 0.2.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.2.0
