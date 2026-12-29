-- @type items u32
SELECT COUNT(*) AS items FROM item WHERE copy = :copy AND type = :type;
