import type { JobStatus } from "@streamist/core/ingest";
import type {
  AlbumDisc,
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
  /** User-configured language of the title on the track itself, if any; `lang` holds the resolved display language. */
  titleLanguage?: string | null | undefined;
  /** Resolved BCP 47 language tag for the title when it differs from the page language; see `textLanguage`. */
  lang?: string | undefined;
  /** Resolved BCP 47 language tag for the album title when it differs from the page language. */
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
  /** Track release date, set only when it differs from the album release date. */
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

/** Metadata for a single album disc; tracks may belong to discs without explicit metadata. */
export interface DiscView extends AlbumDisc {
  /** Resolved BCP 47 language tag for the title. */
  lang?: string | undefined;
}

export interface Collection {
  /** Total track count when `trackIds` is only a partial slice. */
  trackCount?: number | undefined;
  /** Number of tracks crediting this artist in any role (directly or via the track's album). */
  creditedTrackCount?: number | undefined;
  /** Number of albums of which this artist is a primary artist. */
  albumCount?: number | undefined;
  aliases?: string[] | undefined;
  id: string;
  kind: EntityKind;
  title: string;
  /** User-configured language of an album's titles, if any; `lang` holds the resolved display language. */
  titleLanguage?: string | null | undefined;
  /** User-configured language of an artist's names, if any; `lang` holds the resolved display language. */
  nameLanguage?: string | null | undefined;
  /** Resolved BCP 47 language tag for the title when it differs from the page language; see `textLanguage`. */
  lang?: string | undefined;
  /** Formatted album artist credit string. */
  artist?: string | undefined;
  /** Release year of an album, if known. */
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
  /** Album disc metadata sorted by `discNumber`. */
  discs?: DiscView[] | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface Job {
  id: string;
  filename: string;
  /** Number of additional files in the job besides `filename`. */
  otherFiles?: number | undefined;
  /** Server-reported job status. */
  status: JobStatus;
  /** Whether transcoding runs locally on the importing client instead of the server. */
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
