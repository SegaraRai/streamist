-- Device Bound Session Credentials. A browser that binds its session to a key it cannot export
-- trades the session's long-lived cookie for one that lasts minutes, and renews it by signing a
-- challenge with that key.
-- device_key: the public key as a JWK with its algorithm, NULL until the browser binds.
-- token_expires_at: when the current cookie stops working; NULL while it lasts as long as the session.
-- device_challenge: what the browser signs next, single use; NULL once no challenge is open.
ALTER TABLE sessions ADD COLUMN device_key TEXT;
ALTER TABLE sessions ADD COLUMN token_expires_at INTEGER;
ALTER TABLE sessions ADD COLUMN device_challenge TEXT;
ALTER TABLE sessions ADD COLUMN device_challenge_expires_at INTEGER;
