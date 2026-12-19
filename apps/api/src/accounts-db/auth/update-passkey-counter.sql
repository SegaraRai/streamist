UPDATE passkeys
SET counter = :newCounter
WHERE id = :id AND counter = :expectedCounter
RETURNING id;
