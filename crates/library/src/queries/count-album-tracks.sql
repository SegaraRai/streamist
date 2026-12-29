-- @type tracks u32
SELECT COUNT(*) AS tracks FROM item WHERE copy = :copy AND type = 'track' AND owner = :album;
