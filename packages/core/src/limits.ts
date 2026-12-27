/**
 * Operational safety limits for sync payloads, Durable Object storage, and page rendering.
 * These apply uniformly to all accounts (not SaaS plans or quotas); clients import them to
 * validate early against the same limits enforced by the API.
 */
export const LIMITS = {
  /** One uploaded file. */
  uploadBytes: 2 * 1024 * 1024 * 1024,
  /** Files in one import (one upload source). */
  filesPerImport: 2_000,
  /** A CUE sheet or a lyrics file, which the Worker reads whole. */
  textFileBytes: 1024 * 1024,
  /** Maximum JSON-encoded byte size for sidecar lyrics carried in an import queue message (queues cap messages at 128 KB). */
  importedLyricsBytes: 64 * 1024,
  /** Parts of one upload; R2 takes no more. */
  uploadParts: 10_000,
  /** Parts that one request signs or records. */
  partsPerRequest: 1_000,
  /** Uploads of one account that have started but not finished. */
  pendingUploads: 1_000,
  /** Images of one album; booklets scan many pages. */
  albumImages: 200,
  /** Maximum byte size for album attachments (e.g., rip logs, booklets), which the Worker reads to compute hashes. */
  attachmentBytes: 200 * 1024 * 1024,
  /** Maximum attachments per album (imports may exceed this when bundling supplemental files). */
  albumAttachments: 500,
  /** Maximum embedded pictures imported per audio file; additional pictures are skipped and counted. */
  embeddedPictures: 48,
  /** Maximum output artifacts per transcoder request. */
  transformOutputs: 512,
  /** Ranges of one file that a transcoder request measures. */
  inspectRanges: 256,
  /** Silence that the transcoder adds to one track. */
  silenceSeconds: 60,
  /** The widest rendition of an image. */
  imageWidth: 16_384,
  /** The highest bitrate of Opus. */
  opusKbps: 512,
  /** Images of one artist, track or playlist. */
  otherImages: 100,
  /** Entries of one playlist, and tracks of one play queue. */
  playlistTracks: 10_000,
  /** Entries that one request adds to a playlist or removes. */
  playlistEdit: 1_000,
  /** Credits of one album or track. */
  credits: 100,
  /** Media that one request asks for links to, or for an archive of. */
  mediaLinks: 100,
  /** Jobs on one page. */
  jobPage: 100,
  /** Maximum devices tracked per account playback hub (least recently seen is evicted). */
  playbackDevices: 100,
  /** Maximum active browser sessions and OAuth grants per account (oldest is evicted). */
  signedInDevices: 200,
  /** Registration links that have not been used or expired yet. */
  openInvitations: 20,
  /** Profiles of one library. */
  profiles: 20,
  /** Characters of the library policy, which agents read whole. */
  policyText: 20_000,
  /** Tags of one library. */
  tags: 1_000,
  /** Other names of one artist. */
  artistAliases: 200,
  /** Maximum disc or track number (rejects implausible values such as years). */
  trackNumber: 999,
  /** The fastest tempo of a track. */
  bpm: 9_999,
  /** One playback WebSocket message. */
  playbackMessageBytes: 1_000_000,
} as const;

/** Returns the maximum number of images allowed for an entity of `ownerType`. */
export function imageLimit(ownerType: "album" | "artist" | "track" | "playlist"): number {
  return ownerType === "album" ? LIMITS.albumImages : LIMITS.otherImages;
}

/** API error code returned when a request exceeds one of `LIMITS`. */
export const LIMIT_EXCEEDED = "limit_exceeded";

/** API error code returned on rate limiting; check `Retry-After` for the retry delay. */
export const RATE_LIMITED = "rate_limited";
