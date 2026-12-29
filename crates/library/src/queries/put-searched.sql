-- @type :readable bool
INSERT OR REPLACE INTO searched (n, copy, folded, letters, readable)
VALUES (:n, :copy, :folded, :letters, :readable);
