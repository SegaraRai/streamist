SELECT variant.id AS variant_id, variant.image_id, variant.purpose, variant.width, variant.height
FROM image_variants AS variant
JOIN records AS record ON record.id = variant.id
ORDER BY variant.image_id, variant.width, record.revision, variant.id;
