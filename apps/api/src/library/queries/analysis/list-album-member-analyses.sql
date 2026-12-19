SELECT analysis.loudness_histogram, analysis.true_peak_dbtp
FROM entities AS track
JOIN track_analysis AS analysis ON analysis.track_id = track.entity_id
WHERE track.entity_type = 'track'
  AND track.deleted = 0
  AND json_extract(track.payload, '$.albumId') = :albumId::text;
