SELECT variant.variant_id, variant.image_id, variant.purpose, variant.width, variant.height
FROM image_variants AS variant
CROSS JOIN entities AS entity
  ON entity.entity_type = 'imageVariant' AND entity.entity_id = variant.variant_id
WHERE entity.deleted = 0
ORDER BY variant.image_id, variant.width, entity.revision, variant.variant_id;
