-- Its tokens go with it.
DELETE FROM oauth_grants
WHERE id = :grantId;
