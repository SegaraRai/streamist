INSERT INTO tracks(
  id, album_id, source_file_id, title, sort_title, title_language, disc_number, track_number,
  duration_ms, release_date, release_precision, genre, bpm, isrc, cue_range_json,
  cue_flags_json, pregap_frames, postgap_frames, created_at
) VALUES (
  :id, :albumId, :sourceFileId, :title, :sortTitle, :titleLanguage, :discNumber, :trackNumber,
  :durationMs, :releaseDate, :releasePrecision, :genre, :bpm, :isrc, :cueRangeJson,
  :cueFlagsJson, :pregapFrames, :postgapFrames, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  album_id = excluded.album_id,
  source_file_id = excluded.source_file_id,
  title = excluded.title,
  sort_title = excluded.sort_title,
  title_language = excluded.title_language,
  disc_number = excluded.disc_number,
  track_number = excluded.track_number,
  duration_ms = excluded.duration_ms,
  release_date = excluded.release_date,
  release_precision = excluded.release_precision,
  genre = excluded.genre,
  bpm = excluded.bpm,
  isrc = excluded.isrc,
  cue_range_json = excluded.cue_range_json,
  cue_flags_json = excluded.cue_flags_json,
  pregap_frames = excluded.pregap_frames,
  postgap_frames = excluded.postgap_frames;
