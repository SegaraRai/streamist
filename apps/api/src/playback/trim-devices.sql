DELETE FROM playback_devices
WHERE device_id NOT IN (
  SELECT device_id
  FROM playback_devices
  ORDER BY updated_at DESC
  LIMIT :limit
);
