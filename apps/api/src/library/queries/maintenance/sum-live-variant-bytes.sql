SELECT COALESCE(SUM(byte_size), 0) AS bytes
FROM (
  SELECT byte_size FROM audio_variants
  UNION ALL
  SELECT byte_size FROM image_variants
);
