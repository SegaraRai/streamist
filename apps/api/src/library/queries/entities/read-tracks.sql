SELECT track.id, track.album_id, track.source_file_id, track.title, track.sort_title, track.title_language,
  track.disc_number, track.track_number, track.duration_ms, track.release_date,
  track.release_precision, track.genre, track.bpm, track.isrc, track.cue_range_json,
  track.cue_flags_json, track.pregap_frames, track.postgap_frames,
  (SELECT json_group_array(json_object(
      'artistId', credit.artist_id, 'role', credit.role, 'creditedAs', credit.credited_as,
      'leadingJoin', credit.leading_join, 'roleLabel', credit.role_label
    ))
    FROM (SELECT * FROM track_credits WHERE track_id = track.id ORDER BY position) AS credit
  ) AS credits_json,
  (SELECT json_group_array(tagging.tag_id)
    FROM (SELECT tag_id FROM track_tags WHERE track_id = track.id ORDER BY position) AS tagging
  ) AS tag_ids_json,
  track.created_at
FROM tracks AS track
WHERE track.id IN (SELECT value FROM json_each(:idsJson));
