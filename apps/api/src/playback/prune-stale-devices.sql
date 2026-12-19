DELETE FROM playback_devices
WHERE updated_at < :cutoff;
