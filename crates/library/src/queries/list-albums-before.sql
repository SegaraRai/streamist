SELECT id FROM item WHERE copy = :copy AND type = 'album' AND created < :before
ORDER BY created DESC, id DESC LIMIT -1 OFFSET :offset;
