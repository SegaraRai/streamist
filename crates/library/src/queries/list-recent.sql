SELECT id FROM item WHERE copy = :copy AND type = :type
ORDER BY updated DESC, id DESC LIMIT :limit OFFSET :offset;
