import type {
  AudioVariant,
  CreditRole,
  ImagePalette,
  JobStatus,
  PublicSourceFile,
  ReleaseDate,
} from "@streamist/core";

export * from "./api-transport.ts";
export * from "./media.ts";
export * from "./playback.ts";
export * from "./playback-backend.ts";
export * from "./playback-presentation.ts";

export type EntityKind = "album" | "artist" | "playlist";

export interface ArtworkRendition {
  src: string;
  /** Canonical `/media/image/...` path for native integrations that cannot load WebView protocols. */
  canonicalSrc?: string;
  width: number;
  height: number;
}

export interface ArtworkSource {
  id: string;
  sources: readonly ArtworkRendition[];
  width: number;
  height: number;
  palette: ImagePalette;
  placeholder?: string | null;
}

export interface ArtistCreditView {
  creditedAs?: string | null | undefined;
  leadingJoin?: string | null | undefined;
  roleLabel?: string | null | undefined;
  aliases?: string[] | undefined;
  sortName?: string | null | undefined;
  artistId: string;
  artistName: string;
  role: CreditRole;
}

export interface VariantView {
  id: string;
  label: string;
  audioUrl: string;
  format: string;
  purpose: AudioVariant["purpose"];
  mediaType: string;
  byteSize: number;
  bitrateKbps?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface TagView {
  id: string;
  name: string;
}

export interface Track {
  id: string;
  title: string;
  sortTitle?: string | null;
  /** The language the user set on the track itself, if any; `lang` resolves the one shown. */
  language?: string | null | undefined;
  /** The title's language as BCP 47, where it is not the page's; see `textLanguage`. */
  lang?: string | undefined;
  /** The album title's language, likewise. */
  albumLang?: string | undefined;
  artist: string;
  primaryArtistId?: string;
  credits?: ArtistCreditView[];
  /** Primary artists of the track's album. */
  albumPrimaryArtistIds?: string[];
  album: string;
  albumId?: string;
  duration: number;
  durationMs?: number;
  discNumber?: number;
  trackNumber?: number;
  /** Only when it differs from the album's. */
  releaseDate?: ReleaseDate | null;
  albumReleaseDate?: ReleaseDate | null;
  genre?: string | null;
  bpm?: number | null;
  isrc?: string | null;
  cueFlags?: string[];
  pregapFrames?: number | null;
  postgapFrames?: number | null;
  sourceFile?: PublicSourceFile;
  createdAt?: string;
  updatedAt?: string;
  accent: string;
  artwork?: ArtworkSource;
  variants?: VariantView[];
  /** Measured loudness in LUFS; null for silence. */
  loudness?: {
    trackLufs: number | null;
    albumLufs: number | null;
  };
  /** Tags assigned to the track itself. */
  tags?: TagView[];
  /** Tags the track inherits from its album. */
  albumTags?: TagView[];
}

export interface Collection {
  /** How many tracks it has, where `trackIds` does not list them all. */
  trackCount?: number | undefined;
  /** How many tracks credit an artist in any role, on themselves or on their album. */
  creditedTrackCount?: number | undefined;
  aliases?: string[] | undefined;
  id: string;
  kind: EntityKind;
  title: string;
  /** The language the user set on an album or artist, if any; `lang` resolves the one shown. */
  language?: string | null | undefined;
  /** The title's language as BCP 47, where it is not the page's; see `textLanguage`. */
  lang?: string | undefined;
  /** The artist credit of an album, as one name. */
  artist?: string;
  /** The release year of an album, where known. */
  year?: string | null;
  accent: string;
  /** Tracks in order; a playlist may list a track more than once. */
  trackIds: string[];
  /** A playlist's entries, in the same order as `trackIds`. */
  entries?: { id: string; trackId: string }[];
  description?: string;
  sortTitle?: string | null;
  sortName?: string | null;
  primaryArtistId?: string;
  credits?: ArtistCreditView[];
  artwork?: ArtworkSource;
  backgroundArtwork?: ArtworkSource;
  /** Tags assigned to an album. */
  tags?: TagView[];
  releaseDate?: ReleaseDate | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Job {
  id: string;
  filename: string;
  /** Files of the job besides `filename`. */
  otherFiles?: number;
  /** The job's status as the server reports it. */
  status: JobStatus;
  /** Whether the computer that imported it converts it, rather than the server. */
  convertsLocally?: boolean;
  progress: number;
  createdAt: string;
  detail?: string;
}

export interface LibrarySnapshot {
  tracks: Track[];
  collections: Collection[];
  /** Every tag, sorted by name. */
  tags: TagView[];
  jobs: Job[];
  updatedAt: string;
}
