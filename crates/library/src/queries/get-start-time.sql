-- Now, but no earlier than the last track was added, by whatever clock.
SELECT MAX(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), COALESCE(MAX(created), '')) AS started_at
FROM item WHERE copy = :copy AND type = 'track';
