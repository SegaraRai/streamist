SELECT blob.object_key, blob.media_type, NULL AS filename
FROM image_variants AS media
JOIN media_blobs AS blob ON blob.object_key = media.blob_object_key
JOIN entities AS entity ON entity.entity_type = 'imageVariant' AND entity.entity_id = media.variant_id
WHERE media.variant_id = :id AND entity.deleted = 0
LIMIT 1;
