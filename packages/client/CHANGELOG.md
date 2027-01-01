# @streamist/client

## 0.16.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.16.0

## 0.15.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.15.0

## 0.14.1

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.14.1

## 0.14.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.13.0

## 0.12.1

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.12.1

## 0.12.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.12.0

## 0.11.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.11.0

## 0.10.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.4.0

## 0.3.0

### Minor Changes

- Credits now support editing and preserving per-credit display names (`creditedAs`): the credit editor exposes a "Credited as" field, playback views show `creditedAs`, and merging artists keeps the source artist's name as `creditedAs` by default (with an option to turn it off in the UI, CLI, and MCP). Artists can now edit their aliases in the UI, and imports match unique aliases against existing artists while keeping the tag's wording in `creditedAs`. Merged albums and artists also record redirects so old album and artist URLs redirect to the target.

- When the playing track's artwork, title, artist or album changes, the system media controls and the Windows and Android players show the change without restarting the track.

- Playing from the tracks page or an artist plays the whole list, however large the library: devices share only which list plays, and each builds it from its own library. The CLI and the MCP server report the playing context instead of every queued track, and list the queue a page at a time with `streamist playback queue` and the `get_playback_queue` tool.

- Encode a compact 40-byte Oklab DCT spatial placeholder (`v1:<base64url>`) alongside each uploaded image and decode it into a blurred loading backdrop in the web and native apps, falling back to palette gradients for older images.

- The play queue is rebuilt around entries. Playing a track from the middle of a list now continues with the tracks after it, the same track can be queued twice, turning shuffle off restores the original order, "Play next" and "Add to queue" play before the rest of the list, a track that cannot play is skipped, and when the queue finishes it returns to its first track, ready to play again. Remote queue edits name the entry they mean, so they no longer hit a neighbour. Dragging the volume slider of another device no longer snaps back.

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
