SELECT users.id, users.username, users.display_name, users.locale,
       users.created_at, users.updated_at, users.durable_object_name, users.is_owner,
       sessions.id AS session_id, sessions.last_seen_at
FROM sessions
JOIN users ON users.id = sessions.user_id
WHERE sessions.token_hash = :tokenHash AND sessions.expires_at > :now
  AND (sessions.token_expires_at IS NULL OR sessions.token_expires_at > :now);
