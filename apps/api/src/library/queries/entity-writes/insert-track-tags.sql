INSERT INTO track_tags(track_id, position, tag_id)
SELECT :ownerId, item.key, item.value
FROM json_each(:tagIdsJson) AS item;
