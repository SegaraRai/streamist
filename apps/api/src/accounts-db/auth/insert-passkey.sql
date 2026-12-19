INSERT INTO passkeys
  (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, name)
VALUES (:id, :userId, :publicKey, :counter, :transports, :deviceType, :backedUp, :createdAt, :name);
