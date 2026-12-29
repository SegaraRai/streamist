-- Current timestamp, clamped to at least the latest track's created_at timestamp to handle clock skew.
SELECT MAX(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), COALESCE(MAX(created), '')) AS started_at
FROM item WHERE copy = :copy AND type = 'track';
