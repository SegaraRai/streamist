SELECT analysis.analysis, analysis.measured_at
FROM track_analysis AS analysis
JOIN entities AS track
  ON track.entity_type = 'track' AND track.entity_id = analysis.track_id
WHERE analysis.track_id = :trackId AND track.deleted = 0;
