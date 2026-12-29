SELECT id FROM item WHERE copy = :copy AND type = 'album'
ORDER BY created DESC, id DESC LIMIT :limit OFFSET :offset;
