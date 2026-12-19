SELECT g.family_id, g.client_id, g.name, g.created_at,
       MAX(r.created_at) AS last_used_at, MAX(r.expires_at) AS expires_at, MAX(r.scope) AS scope,
       MAX(m.client_name) AS client_name
FROM oauth_grants g
JOIN oauth_refresh_tokens r ON r.family_id = g.family_id
LEFT JOIN oauth_client_metadata m ON m.client_id = g.client_id
WHERE g.user_id = :userId AND r.revoked_at IS NULL AND r.replaced_by_hash IS NULL
  AND r.expires_at > :now
GROUP BY g.family_id
ORDER BY last_used_at DESC;
