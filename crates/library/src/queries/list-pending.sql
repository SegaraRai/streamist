SELECT hidden.id, entity.value FROM hidden
LEFT JOIN entity ON entity.copy = hidden.copy AND entity.id = hidden.id
WHERE hidden.copy = :copy;
