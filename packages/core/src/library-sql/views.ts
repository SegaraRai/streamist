import { integer, real, text, timestamps, type SqlView } from "./columns.ts";

export const LIBRARY_SQL_VIEWS: readonly SqlView[] = [
  {
    name: "albums",
    select: `SELECT a.id, a.title, a.sort_title, a.title_language, a.artist_id, a.release_date,
        a.release_precision, a.release_year, a.description,
        (SELECT COUNT(DISTINCT t.disc_number) FROM track_rows t WHERE t.album_id = a.id)
          AS disc_count,
        (SELECT i.id FROM images i WHERE i.owner_id = a.id AND i.role = 'artwork' LIMIT 1)
          AS artwork_id,
        a.integrated_lufs, a.true_peak_dbtp, a.created_at, a.updated_at
      FROM album_rows a`,
    columns: [
      text("id"),
      text("title"),
      text("sort_title"),
      text(
        "title_language",
        "BCP 47 language of the titles, not of the songs, where the user set one",
      ),
      text("artist_id", "the first primary artist; all artists are in credits"),
      text("release_date", "YYYY-MM-DD; parts beyond release_precision are the first"),
      text("release_precision", "year, month or day"),
      integer("release_year"),
      text("description"),
      integer("disc_count", "discs that have tracks"),
      text("artwork_id", "its artwork in images; null without artwork"),
      real("integrated_lufs"),
      real("true_peak_dbtp"),
      ...timestamps,
    ],
  },
  {
    name: "tracks",
    select: `SELECT t.id, t.title, t.sort_title,
        COALESCE(t.own_title_language, a.title_language) AS title_language,
        t.own_title_language IS NULL AS title_language_from_album, t.album_id, t.artist_id, t.disc_number,
        t.track_number, t.duration_ms,
        COALESCE(t.own_release_date, a.release_date) AS release_date,
        CASE WHEN t.own_release_date IS NULL THEN a.release_precision
          ELSE t.own_release_precision END AS release_precision,
        CAST(substr(COALESCE(t.own_release_date, a.release_date), 1, 4) AS INTEGER) AS release_year,
        t.own_release_date IS NULL AS release_date_from_album,
        t.genre, t.bpm, t.isrc, t.integrated_lufs, t.true_peak_dbtp, t.loudness_range_lu, t.mono,
        t.audible_start_ms, t.audible_end_ms, t.pcm_sha256, t.sample_peak_dbfs, t.clipped_samples,
        t.clip_events, t.effective_bit_depth, t.stereo_correlation,
        t.lyrics_kind, t.has_comment, t.source_tags, t.playable, t.encoded_byte_size,
        t.cue_split, t.cue_sheet_name, t.file_id, t.file_name, t.file_media_type,
        t.file_byte_size, t.codec, t.lossless, t.sample_rate, t.bit_depth, t.channels,
        t.bitrate_kbps, t.created_at, t.updated_at
      FROM track_rows t LEFT JOIN album_rows a ON a.id = t.album_id`,
    columns: [
      text("id"),
      text("title"),
      text("sort_title"),
      text(
        "title_language",
        "BCP 47 language of the title, not of the song: the track's own, else its album's",
      ),
      integer(
        "title_language_from_album",
        "1 when the track sets no title language of its own, so title_language is the album's (null if that has none)",
      ),
      text("album_id"),
      text("artist_id", "the first primary artist; all artists are in credits"),
      integer("disc_number"),
      integer("track_number"),
      integer("duration_ms"),
      text("release_date", "the track's own, else its album's"),
      text("release_precision"),
      integer("release_year"),
      integer("release_date_from_album", "1 when release_date is the album's"),
      text("genre"),
      real("bpm"),
      text("isrc"),
      real("integrated_lufs"),
      real("true_peak_dbtp"),
      real("loudness_range_lu"),
      integer("mono", "1 for a mono recording"),
      integer(
        "audible_start_ms",
        "end of leading silence in ms; null if the track is completely silent",
      ),
      integer("audible_end_ms", "where the trailing silence begins"),
      text(
        "pcm_sha256",
        "of the track's decoded samples: the same for identical audio in different lossless files, whatever their tags or format; lossy files rarely match",
      ),
      real("sample_peak_dbfs", "null for digital silence"),
      integer("clipped_samples", "samples in runs at full scale"),
      integer("clip_events", "how many such runs"),
      integer(
        "effective_bit_depth",
        "bits the samples really use, up to 24: 16 in a 24-bit file means padded 16-bit audio; says nothing about lossy files",
      ),
      real(
        "stereo_correlation",
        "from -1 to 1, where 1 is the same in both channels; null when not measured",
      ),
      text(
        "lyrics_kind",
        "lrc: timed lyrics that follow the music; plain: lyrics without times; null: no lyrics. get_track_details reads the text",
      ),
      integer("has_comment", "1 when the track has a comment"),
      text(
        "source_tags",
        "JSON object of the tags the file carried when it was added, without its comment: title, album, artist, albumArtist, trackNumber, discNumber, genre, releaseDate {value, precision}, isrc, songwriter, composer, lyricist, bpm, and plural keys such as artists for several names; read with source_tags ->> '$.title'",
      ),
      integer("playable", "0 when no encoded audio to stream exists"),
      integer("encoded_byte_size", "all encoded files of the track together"),
      integer("cue_split", "1 when the track is a part of its file, cut by a CUE sheet"),
      text("cue_sheet_name", "the uploaded CUE sheet"),
      text(
        "file_id",
        "the uploaded file, which the tracks of a CUE sheet share; null when it is not stored",
      ),
      text("file_name"),
      text("file_media_type"),
      integer(
        "file_byte_size",
        "of the whole file, so tracks that share it repeat it: sum byte_size of source_files instead",
      ),
      text("codec", "of the uploaded file, like the columns after it; null when not measured"),
      integer("lossless", "1 or 0"),
      integer("sample_rate", "Hz"),
      integer("bit_depth", "null for lossy codecs"),
      integer("channels"),
      integer("bitrate_kbps"),
      ...timestamps,
    ],
  },
  {
    name: "source_files",
    select: `SELECT file_id AS id, MIN(file_name) AS name, MIN(file_media_type) AS media_type,
        MIN(file_byte_size) AS byte_size, MIN(file_sha256) AS sha256, MIN(file_crc32) AS crc32,
        MIN(file_created_at) AS created_at, COUNT(*) AS track_count
      FROM track_rows WHERE file_id IS NOT NULL GROUP BY file_id`,
    columns: [
      text("id", "an uploaded audio file once, however many tracks it holds; tracks.file_id"),
      text("name"),
      text("media_type"),
      integer("byte_size"),
      text(
        "sha256",
        "of the file, in hex; null when not measured. See tracks.pcm_sha256 for its audio",
      ),
      text("crc32", "of the file, 8 hex digits"),
      text("created_at", "when it was uploaded, ISO 8601"),
      integer("track_count"),
    ],
  },
  {
    name: "track_tags",
    select: `SELECT track_id, tag_id, 0 AS inherited FROM track_tag_rows
      UNION ALL
      SELECT t.id, at.tag_id, 1 FROM track_rows t JOIN album_tags at ON at.album_id = t.album_id
        WHERE NOT EXISTS (
          SELECT 1 FROM track_tag_rows own WHERE own.track_id = t.id AND own.tag_id = at.tag_id
        )`,
    columns: [
      text("track_id"),
      text("tag_id"),
      integer("inherited", "1 when the track has the tag through its album"),
    ],
  },
];
