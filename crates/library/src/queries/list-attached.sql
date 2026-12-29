SELECT id FROM item WHERE copy = :copy AND type IN ('attachment', 'image') AND owner = :owner;
