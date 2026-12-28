SELECT album_id, integrated_lufs, true_peak_dbtp, track_count
FROM album_analysis
WHERE album_id IN (SELECT value FROM json_each(:ids));
