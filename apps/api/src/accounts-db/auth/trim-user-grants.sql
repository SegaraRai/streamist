DELETE FROM oauth_grants
WHERE user_id = :userId AND id NOT IN (
  SELECT oauth_grants.id
  FROM oauth_grants
  JOIN oauth_refresh_tokens AS token
    ON token.grant_id = oauth_grants.id AND token.replaced_by_hash IS NULL
  WHERE oauth_grants.user_id = :userId
  ORDER BY token.created_at DESC
  LIMIT :limit
);
