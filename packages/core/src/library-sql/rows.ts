import { primaryArtistId } from "../library/credits.ts";
import { hasPlayableAudio, type PublicLibraryEntity } from "../library/public-library.ts";
import type { AudioSignal } from "../media/audio-analysis.ts";
import { parseLyrics } from "../media/lyrics.ts";
import { bool } from "./columns.ts";
import { fingerprint } from "./fingerprint.ts";
import type { LibrarySqlRow, LibrarySqlRows, LibrarySqlTableName } from "./tables.ts";

/**
 * Maps each entity type to the SQL tables and foreign-key columns it owns.
 * Updating an entity deletes its existing rows in those tables and inserts the new rows.
 */
export const LIBRARY_SQL_OWNED: Partial<
  Record<PublicLibraryEntity["entityType"], readonly { table: LibrarySqlTableName; key: string }[]>
> = {
  artist: [{ table: "artists", key: "id" }],
  album: [
    { table: "album_rows", key: "id" },
    { table: "album_discs", key: "album_id" },
    { table: "album_tags", key: "album_id" },
    { table: "credits", key: "subject_id" },
  ],
  track: [
    { table: "track_rows", key: "id" },
    { table: "track_tag_rows", key: "track_id" },
    { table: "credits", key: "subject_id" },
  ],
  tag: [{ table: "tags", key: "id" }],
  playlist: [
    { table: "playlists", key: "id" },
    { table: "playlist_entries", key: "playlist_id" },
  ],
  image: [{ table: "images", key: "id" }],
  attachment: [{ table: "attachments", key: "id" }],
};

function credits(
  subjectType: "album" | "track",
  subjectId: string,
  list: readonly {
    artistId: string;
    creditedAs: string | null;
    leadingJoin: string | null;
    role: string;
    roleLabel: string | null;
  }[],
): LibrarySqlRow[] {
  return list.map((credit, position) => ({
    subject_type: subjectType,
    subject_id: subjectId,
    position,
    artist_id: credit.artistId,
    credited_as: credit.creditedAs,
    leading_join: credit.leadingJoin,
    role: credit.role,
    role_label: credit.roleLabel,
  }));
}

const year = (date: string | null | undefined) => (date ? Number(date.slice(0, 4)) : null);

/** Server-only entity fields exposed in SQL tables but omitted from client sync snapshots to keep snapshots small. */
export interface LibrarySqlExtras {
  /** Digests of the entity's uploaded file; null until measured. */
  sha256: string | null;
  crc32: number | null;
  /** Present for tracks. */
  track?: {
    lyricsKind: "plain" | "lrc" | null;
    hasComment: boolean;
    /** JSON-encoded source file tags (excluding comments). */
    sourceTags: string | null;
    signal: AudioSignal | null;
  };
}

const NO_EXTRAS: LibrarySqlExtras = {
  sha256: null,
  crc32: null,
};

/** CRC-32 values are written in hexadecimal by the tools that users compare them with. */
const digests = ({ sha256, crc32 }: LibrarySqlExtras) => ({
  file_sha256: sha256,
  file_crc32: crc32 === null ? null : crc32.toString(16).padStart(8, "0"),
});

/** Returns `"lrc"` for timed lyrics parseable by the player, `"plain"` for untimed text, or null if empty. */
export function lyricsKind(lyrics: string | null): "lrc" | "plain" | null {
  if (!lyrics?.trim()) {
    return null;
  }
  return parseLyrics(lyrics).lines ? "lrc" : "plain";
}

/** Extracts the source file ID from a relative or absolute `/media/source/{id}` path. */
const sourceFileId = (path: string | null | undefined) => path?.split("/").at(-1) ?? null;

/** Projects an entity into its owned SQL table rows ({@link LIBRARY_SQL_OWNED}); `extras` supplies what the entity itself lacks. */
export function librarySqlRows(
  entity: PublicLibraryEntity,
  extras: LibrarySqlExtras = NO_EXTRAS,
): LibrarySqlRows {
  const stamps = {
    created_at: entity.createdAt,
    updated_at: entity.updatedAt,
  };
  switch (entity.entityType) {
    case "artist":
      return {
        artists: [
          {
            id: entity.id,
            name: entity.name,
            sort_name: entity.sortName,
            name_language: entity.nameLanguage,
            aliases: JSON.stringify(entity.aliases),
            description: entity.description,
            ...stamps,
          },
        ],
      };
    case "album":
      return {
        album_rows: [
          {
            id: entity.id,
            title: entity.title,
            sort_title: entity.sortTitle,
            title_language: entity.titleLanguage,
            artist_id: primaryArtistId(entity.credits),
            release_date: entity.releaseDate?.value ?? null,
            release_precision: entity.releaseDate?.precision ?? null,
            release_year: year(entity.releaseDate?.value),
            description: entity.description,
            integrated_lufs: entity.analysis.integratedLufs ?? null,
            true_peak_dbtp: entity.analysis.truePeakDbtp ?? null,
            ...stamps,
          },
        ],
        album_discs: entity.discs.map((disc) => ({
          album_id: entity.id,
          disc_number: disc.discNumber,
          title: disc.title,
          catalog: disc.catalog,
        })),
        album_tags: entity.tagIds.map((tagId, position) => ({
          album_id: entity.id,
          tag_id: tagId,
          position,
        })),
        credits: credits("album", entity.id, entity.credits),
      };
    case "track": {
      const audio = entity.sourceFile?.audio;
      const signal = extras.track?.signal;
      return {
        track_rows: [
          {
            id: entity.id,
            title: entity.title,
            sort_title: entity.sortTitle,
            own_title_language: entity.titleLanguage,
            album_id: entity.albumId,
            artist_id: primaryArtistId(entity.credits),
            disc_number: entity.discNumber,
            track_number: entity.trackNumber,
            duration_ms: entity.durationMs,
            own_release_date: entity.releaseDate?.value ?? null,
            own_release_precision: entity.releaseDate?.precision ?? null,
            genre: entity.genre,
            bpm: entity.bpm,
            isrc: entity.isrc,
            integrated_lufs: entity.analysis.integratedLufs ?? null,
            true_peak_dbtp: entity.analysis.truePeakDbtp ?? null,
            loudness_range_lu: entity.analysis.loudnessRangeLu ?? null,
            mono: bool(entity.analysis.mono),
            audible_start_ms: entity.analysis.audibleStartMs,
            audible_end_ms: entity.analysis.audibleEndMs,
            pcm_sha256: signal?.pcmSha256 ?? null,
            sample_peak_dbfs: signal?.samplePeakDbfs ?? null,
            clipped_samples: signal?.clippedSamples ?? null,
            clip_events: signal?.clipEvents ?? null,
            effective_bit_depth: signal?.effectiveBitDepth ?? null,
            stereo_correlation: signal?.stereoCorrelation ?? null,
            lyrics_kind: extras.track?.lyricsKind ?? null,
            has_comment: bool(extras.track?.hasComment ?? false),
            source_tags: extras.track?.sourceTags ?? null,
            playable: bool(hasPlayableAudio(entity)),
            encoded_byte_size: entity.variants.reduce((sum, { byteSize }) => sum + byteSize, 0),
            cue_split: bool(entity.cueRange !== null),
            cue_sheet_name: entity.sourceFile?.cueSheet?.filename ?? null,
            file_id: sourceFileId(entity.sourceFile?.downloadPath),
            file_name: entity.sourceFile?.filename ?? null,
            file_media_type: entity.sourceFile?.mediaType ?? null,
            file_byte_size: entity.sourceFile?.byteSize ?? null,
            ...digests(extras),
            file_created_at: entity.sourceFile?.createdAt ?? null,
            codec: audio?.codec ?? null,
            lossless: audio ? bool(audio.lossless) : null,
            sample_rate: audio?.sampleRate ?? null,
            bit_depth: audio?.bitDepth ?? null,
            channels: audio?.channels ?? null,
            bitrate_kbps: audio?.bitrateKbps ?? null,
            ...stamps,
          },
        ],
        track_tag_rows: entity.tagIds.map((tagId, position) => ({
          track_id: entity.id,
          tag_id: tagId,
          position,
        })),
        credits: credits("track", entity.id, entity.credits),
      };
    }
    case "tag":
      return {
        tags: [
          {
            id: entity.id,
            name: entity.name,
            ...stamps,
          },
        ],
      };
    case "playlist":
      return {
        playlists: [
          {
            id: entity.id,
            title: entity.title,
            description: entity.description,
            track_count: entity.entries.length,
            ...stamps,
          },
        ],
        playlist_entries: entity.entries.map((entry, position) => ({
          playlist_id: entity.id,
          position,
          entry_id: entry.id,
          track_id: entry.trackId,
        })),
      };
    case "image":
      return {
        images: [
          {
            id: entity.id,
            owner_type: entity.owner.type,
            owner_id: entity.owner.id,
            role: entity.role,
            name: entity.name,
            width: entity.width,
            height: entity.height,
            file_name: entity.sourceFile?.filename ?? null,
            file_media_type: entity.sourceFile?.mediaType ?? null,
            file_byte_size: entity.sourceFile?.byteSize ?? null,
            ...digests(extras),
            format: entity.sourceInfo?.format ?? null,
            bit_depth: entity.sourceInfo?.bitDepth ?? null,
            color_format: entity.sourceInfo?.colorFormat ?? null,
            color_space: entity.sourceInfo?.colorSpace ?? null,
            has_alpha: entity.sourceInfo ? bool(entity.sourceInfo.hasAlpha) : null,
            ...stamps,
          },
        ],
      };
    case "attachment":
      return {
        attachments: [
          {
            id: entity.id,
            album_id: entity.albumId,
            name: entity.name,
            file_media_type: entity.sourceFile?.mediaType ?? null,
            file_byte_size: entity.sourceFile?.byteSize ?? null,
            ...digests(extras),
            ...stamps,
          },
        ],
      };
    default:
      return {};
  }
}

/** Computes a content hash of an entity's SQL rows to skip rewriting unchanged records. */
export function librarySqlFingerprint(rows: LibrarySqlRows): string {
  return fingerprint(JSON.stringify(rows));
}
