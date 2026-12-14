import type {
  AudioVariant,
  CreditRole,
  ImagePalette,
  ReleaseDate,
  SourceFileKind,
  Track as LibraryTrack,
} from "@streamist/core";

export * from "./playback";
export * from "./playback-presentation";
export * from "./api-transport";
export * from "./media";
export * from "./offline";

export type EntityKind = "album" | "artist" | "playlist";

export interface ArtworkSource {
  src: string;
  /** Canonical network URL for native integrations that cannot load WebView protocols. */
  canonicalSrc?: string;
  srcset?: string;
  width?: number;
  height?: number;
  palette: ImagePalette;
}

export interface ArtistCreditView {
  creditedAs?: string | undefined;
  leadingJoin?: string | undefined;
  roleLabel?: string | undefined;
  aliases?: string[] | undefined;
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
  artist: string;
  primaryArtistId?: string;
  credits?: ArtistCreditView[];
  album: string;
  albumId?: string;
  duration: number;
  durationMs?: number;
  discNumber?: number;
  trackNumber?: number;
  releaseDate?: ReleaseDate | null;
  genre?: string | null;
  bpm?: number | null;
  comment?: string | null;
  lyrics?: string | null;
  sensitive?: boolean;
  isrc?: string | null;
  songwriter?: string | null;
  cueFlags?: string[];
  pregapFrames?: number | null;
  postgapFrames?: number | null;
  cueGapPolicy?: LibraryTrack["cueGapPolicy"];
  sourceFile?: {
    filename: string;
    kind: SourceFileKind;
    mediaType: string;
    byteSize: number;
    downloadPath: string | null;
    createdAt: string;
    updatedAt: string;
  };
  createdAt?: string;
  updatedAt?: string;
  accent: string;
  artwork?: ArtworkSource;
  audioUrl?: string;
  variants?: VariantView[];
  /** Tags assigned to the track itself. */
  tags?: TagView[];
  /** Tags the track inherits from its album. */
  albumTags?: TagView[];
}

export interface Collection {
  aliases?: string[] | undefined;
  id: string;
  kind: EntityKind;
  title: string;
  subtitle: string;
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
  createdAt?: string;
  updatedAt?: string;
}

export interface Job {
  id: string;
  filename: string;
  state: "queued" | "processing" | "ready" | "failed";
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

export interface Mutation {
  id?: number;
  key: string;
  operation: "like" | "playlist.add" | "playlist.remove";
  payload: Record<string, unknown>;
  createdAt: string;
  attempts: number;
}
