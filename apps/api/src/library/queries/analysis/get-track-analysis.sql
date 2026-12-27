SELECT analysis.analysis, analysis.measured_at
FROM tracks AS track
JOIN track_analysis AS analysis ON analysis.track_id = track.id
WHERE track.id = :trackId;
