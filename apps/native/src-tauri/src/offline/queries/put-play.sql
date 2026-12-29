-- @type :open bool
INSERT OR REPLACE INTO play (account, profile, id, open, play)
VALUES (:account, :profile, :id, :open, :play);
