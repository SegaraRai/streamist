INSERT INTO playback_session (id, payload)
VALUES (1, :payload)
ON CONFLICT (id) DO UPDATE SET payload = excluded.payload;
