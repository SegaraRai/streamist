UPDATE users
SET durable_object_name = :library
WHERE id = :userId AND durable_object_name = :current
RETURNING id;
