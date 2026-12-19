SELECT
  track_id,
  algorithm,
  integrated_lufs,
  true_peak_dbtp,
  loudness_range_lu,
  audible_start_ms,
  audible_end_ms,
  mono
FROM track_analysis
WHERE track_id IN (SELECT value FROM json_each(:ids));
