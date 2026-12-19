INSERT INTO album_analysis (
  album_id,
  integrated_lufs,
  true_peak_dbtp,
  track_count,
  updated_at
)
VALUES (
  :albumId,
  :integratedLufs,
  :truePeakDbtp,
  :trackCount,
  :updatedAt
)
ON CONFLICT (album_id) DO UPDATE SET
  integrated_lufs = excluded.integrated_lufs,
  true_peak_dbtp = excluded.true_peak_dbtp,
  track_count = excluded.track_count,
  updated_at = excluded.updated_at;
