INSERT INTO copy (account, profile) VALUES (:account, :profile)
ON CONFLICT DO UPDATE SET account = account RETURNING n;
