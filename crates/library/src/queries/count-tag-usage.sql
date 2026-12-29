-- @type type crate::Kind
-- @type items u32
SELECT tagged.tag, item.type, COUNT(*) AS items FROM tagged
CROSS JOIN item ON item.n = tagged.owner WHERE tagged.copy = :copy GROUP BY 1, 2;
