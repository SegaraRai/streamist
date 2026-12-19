INSERT INTO track_analysis (
  track_id,
  algorithm,
  integrated_lufs,
  true_peak_dbtp,
  loudness_range_lu,
  audible_start_ms,
  audible_end_ms,
  mono,
  loudness_histogram,
  analysis,
  measured_at
)
VALUES (
  :trackId,
  :algorithm,
  :integratedLufs,
  :truePeakDbtp,
  :loudnessRangeLu,
  :audibleStartMs,
  :audibleEndMs,
  :mono,
  :loudnessHistogram,
  :analysis,
  :measuredAt
)
ON CONFLICT (track_id) DO UPDATE SET
  algorithm = excluded.algorithm,
  integrated_lufs = excluded.integrated_lufs,
  true_peak_dbtp = excluded.true_peak_dbtp,
  loudness_range_lu = excluded.loudness_range_lu,
  audible_start_ms = excluded.audible_start_ms,
  audible_end_ms = excluded.audible_end_ms,
  mono = excluded.mono,
  loudness_histogram = excluded.loudness_histogram,
  analysis = excluded.analysis,
  measured_at = excluded.measured_at;
