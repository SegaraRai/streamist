UPDATE copy SET ready = 0, name = :name, cursor = 0, revision = 0, seen = '' WHERE n = :n;
