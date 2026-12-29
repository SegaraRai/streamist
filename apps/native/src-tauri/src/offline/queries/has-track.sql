-- @type known bool
SELECT EXISTS (
  SELECT 1 FROM track
  WHERE account = :account AND profile = :profile AND id = :id AND path = :path
) AS known;
