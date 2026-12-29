-- @type tracks u32
SELECT COUNT(*) AS tracks FROM entry
CROSS JOIN entity ON entity.copy = :copy AND entity.id = entry.track
WHERE entry.playlist = (SELECT n FROM entity WHERE copy = :copy AND id = :playlist);
