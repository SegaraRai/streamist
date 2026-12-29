-- @type :performs bool
INSERT INTO credit (copy, artist, owner, performs) VALUES (:copy, :artist, :owner, :performs)
ON CONFLICT DO UPDATE SET performs = MAX(performs, excluded.performs);
