import type { JobStatus } from "@streamist/core/ingest";
import type {
  AudioVariant,
  CreditRole,
  ImagePalette,
  PublicSourceFile,
  ReleaseDate,
} from "@streamist/core/library";

export type EntityKind = "album" | "artist" | "playlist";

export interface ArtworkRendition {
  src: string;
  /** Canonical `/media/image/...` path for native integrations that cannot load WebView protocols. */
  canonicalSrc?: string | undefined;
  width: number;
  height: number;
}

export interface ArtworkSource {
  id: string;
  sources: readonly ArtworkRendition[];
  width: number;
  height: number;
  palette: ImagePalette;
  placeholder?: string | null | undefined;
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
  bitrateKbps?: number | null | undefined;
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
  sortTitle?: string | null | undefined;
  /** The language the user set on the track itself, if any; `lang` resolves the one shown. */
  language?: string | null | undefined;
  /** The title's language as BCP 47, where it is not the page's; see `textLanguage`. */
  lang?: string | undefined;
  /** The album title's language, likewise. */
  albumLang?: string | undefined;
  artist: string;
  primaryArtistId?: string | undefined;
  credits?: ArtistCreditView[] | undefined;
  /** Primary artists of the track's album. */
  albumPrimaryArtistIds?: string[] | undefined;
  album: string;
  albumId?: string | undefined;
  duration: number;
  durationMs?: number | undefined;
  discNumber?: number | undefined;
  trackNumber?: number | undefined;
  /** Only when it differs from the album's. */
  releaseDate?: ReleaseDate | null | undefined;
  albumReleaseDate?: ReleaseDate | null | undefined;
  genre?: string | null | undefined;
  bpm?: number | null | undefined;
  isrc?: string | null | undefined;
  cueFlags?: string[] | undefined;
  pregapFrames?: number | null | undefined;
  postgapFrames?: number | null | undefined;
  sourceFile?: PublicSourceFile | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  accent: string;
  artwork?: ArtworkSource | undefined;
  variants?: VariantView[] | undefined;
  /** Measured loudness in LUFS; null for silence. */
  loudness?: {
    trackLufs: number | null;
    albumLufs: number | null;
  };
  /** Tags assigned to the track itself. */
  tags?: TagView[] | undefined;
  /** Tags the track inherits from its album. */
  albumTags?: TagView[] | undefined;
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
  artist?: string | undefined;
  /** The release year of an album, where known. */
  year?: string | null | undefined;
  accent: string;
  /** Tracks in order; a playlist may list a track more than once. */
  trackIds: string[];
  /** A playlist's entries, in the same order as `trackIds`. */
  entries?: { id: string; trackId: string }[] | undefined;
  description?: string | undefined;
  sortTitle?: string | null | undefined;
  sortName?: string | null | undefined;
  primaryArtistId?: string | undefined;
  credits?: ArtistCreditView[] | undefined;
  artwork?: ArtworkSource | undefined;
  backgroundArtwork?: ArtworkSource | undefined;
  /** Tags assigned to an album. */
  tags?: TagView[] | undefined;
  releaseDate?: ReleaseDate | null | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface Job {
  id: string;
  filename: string;
  /** Files of the job besides `filename`. */
  otherFiles?: number | undefined;
  /** The job's status as the server reports it. */
  status: JobStatus;
  /** Whether the computer that imported it converts it, rather than the server. */
  convertsLocally?: boolean | undefined;
  progress: number;
  createdAt: string;
  detail?: string | undefined;
}

export interface LibrarySnapshot {
  tracks: Track[];
  collections: Collection[];
  /** Every tag, sorted by name. */
  tags: TagView[];
  jobs: Job[];
  updatedAt: string;
}
