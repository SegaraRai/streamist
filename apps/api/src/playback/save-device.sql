INSERT INTO playback_devices (device_id, payload, updated_at)
VALUES (:deviceId, :payload, :updatedAt)
ON CONFLICT (device_id) DO UPDATE SET
  payload = excluded.payload,
  updated_at = excluded.updated_at;
