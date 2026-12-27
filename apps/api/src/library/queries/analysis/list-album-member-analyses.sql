SELECT analysis.loudness_histogram, analysis.true_peak_dbtp
FROM tracks AS track
JOIN track_analysis AS analysis ON analysis.track_id = track.id
WHERE track.album_id = :albumId;
