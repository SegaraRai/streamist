-- @type credits u32
SELECT COUNT(*) AS credits FROM credit WHERE copy = :copy AND artist = :artist;
