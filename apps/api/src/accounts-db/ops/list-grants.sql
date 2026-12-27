SELECT g.id, g.client_id, g.name, g.scope, g.created_at,
       r.created_at AS last_used_at, r.expires_at, m.client_name
FROM oauth_grants g
JOIN oauth_refresh_tokens r ON r.grant_id = g.id AND r.replaced_by_hash IS NULL
LEFT JOIN oauth_client_metadata m ON m.client_id = g.client_id
WHERE g.user_id = :userId AND r.expires_at > :now
ORDER BY r.created_at DESC;
