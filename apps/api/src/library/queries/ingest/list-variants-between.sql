SELECT variant.object_key
FROM audio_variants AS variant
JOIN records AS record ON record.id = variant.id
WHERE variant.object_key > :after
  AND variant.object_key <= :upTo
  AND record.revision <= :revision
UNION ALL
SELECT variant.object_key
FROM image_variants AS variant
JOIN records AS record ON record.id = variant.id
WHERE variant.object_key > :after
  AND variant.object_key <= :upTo
  AND record.revision <= :revision;
