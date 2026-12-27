DELETE FROM oauth_authorizations
WHERE code_hash = :codeHash;
