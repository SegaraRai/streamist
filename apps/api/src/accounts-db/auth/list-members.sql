SELECT u.id, u.username, u.display_name, u.is_owner, u.created_at,
       MAX(
         COALESCE((SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id), 0),
         COALESCE((
           SELECT MAX(r.created_at)
           FROM oauth_grants g
           JOIN oauth_refresh_tokens r ON r.grant_id = g.id
           WHERE g.user_id = u.id
         ), 0)
       ) AS last_active_at
FROM users u
ORDER BY u.is_owner DESC, u.created_at;
