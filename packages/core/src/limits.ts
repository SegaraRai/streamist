/**
 * Technical ceilings that keep one instance healthy: sync payloads, Durable Object storage and
 * the number of objects a page renders. They are not plans or quotas, and every account has the
 * same values. Clients read them to refuse early with the same numbers the API enforces.
 */
export const LIMITS = {
  /** One uploaded file. */
  uploadBytes: 2 * 1024 * 1024 * 1024,
  /** Files in one import (one upload source). */
  filesPerImport: 2_000,
  /** A CUE sheet or a lyrics file, which the Worker reads whole. */
  textFileBytes: 1024 * 1024,
  /**
   * Lyrics that a file beside the audio brings, as JSON: they travel with the command that imports
   * the track, and a queue takes messages of 128 KB.
   */
  importedLyricsBytes: 64 * 1024,
  /** Parts of one upload; R2 takes no more. */
  uploadParts: 10_000,
  /** Parts that one request signs or records. */
  partsPerRequest: 1_000,
  /** Uploads of one account that have started but not finished. */
  pendingUploads: 1_000,
  /** Images of one album; booklets scan many pages. */
  albumImages: 200,
  /** A file kept beside the music, such as a rip log or a booklet; the Worker reads it to measure it. */
  attachmentBytes: 200 * 1024 * 1024,
  /**
   * Attachments of one album, which may have a lyrics file for each track. An import may bring more,
   * as nothing else would hold them.
   */
  albumAttachments: 500,
  /** Pictures imported from one audio file's tags; more are left out and reported. */
  embeddedPictures: 48,
  /** Outputs of one transcoder request, which the transcoder refuses beyond. */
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
  /** Devices one account's playback hub remembers; the least recently seen is forgotten. */
  playbackDevices: 100,
  /** Browser sessions, and OAuth grants, of one account; the oldest is signed out. */
  signedInDevices: 200,
  /** Registration links that have not been used or expired yet. */
  openInvitations: 20,
  /** Profiles of one library. */
  profiles: 20,
  /** Tags of one library. */
  tags: 1_000,
  /** Other names of one artist. */
  artistAliases: 200,
  /** The highest disc or track number; a higher one is a mistake, such as a year. */
  trackNumber: 999,
  /** The fastest tempo of a track. */
  bpm: 9_999,
  /** One playback WebSocket message. */
  playbackMessageBytes: 1_000_000,
} as const;

/** The images an owner may have. */
export function imageLimit(ownerType: "album" | "artist" | "track" | "playlist"): number {
  return ownerType === "album" ? LIMITS.albumImages : LIMITS.otherImages;
}

/** The `code` of an error refused by one of the limits. */
export const LIMIT_EXCEEDED = "limit_exceeded";

/** The `code` of an error refused by rate limiting; `Retry-After` says when to try again. */
export const RATE_LIMITED = "rate_limited";
