DELETE FROM oauth_grants
WHERE NOT EXISTS (SELECT 1 FROM oauth_refresh_tokens r WHERE r.family_id = oauth_grants.family_id);
