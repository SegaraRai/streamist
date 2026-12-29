-- Sort key used to order an item within its entity type.
-- @type type crate::Kind
-- @type listed_by Option<String>
-- @type disc i64
-- @type number i64
SELECT type, id,
  CASE type WHEN 'track' THEN owner WHEN 'album' THEN created ELSE sort_key END AS listed_by,
  COALESCE(disc, 0) AS disc, COALESCE(number, 0) AS number
FROM item WHERE n = :n;
