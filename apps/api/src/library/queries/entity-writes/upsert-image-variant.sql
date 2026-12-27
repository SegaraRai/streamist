INSERT INTO image_variants(
  variant_id, user_id, image_id, purpose, format, blob_object_key,
  width, height, created_at
) VALUES (
  :variantId, :userId, :imageId, :purpose, :format, :blobObjectKey,
  :width, :height, :createdAt
)
ON CONFLICT(variant_id) DO UPDATE SET
  user_id = excluded.user_id,
  image_id = excluded.image_id,
  purpose = excluded.purpose,
  format = excluded.format,
  blob_object_key = excluded.blob_object_key,
  width = excluded.width,
  height = excluded.height;
