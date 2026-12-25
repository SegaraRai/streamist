-- What the app or CLI that asks calls the device it runs on, which the consent page suggests as the
-- name of the grant. NULL when it did not say.
ALTER TABLE oauth_authorization_requests ADD COLUMN device_name TEXT;
