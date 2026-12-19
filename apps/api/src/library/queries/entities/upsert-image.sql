INSERT INTO images(
  image_id, owner_type, owner_id, name, role, source_file_id,
  width, height, palette_algorithm, dominant_color, accent_color,
  palette_swatches_json, placeholder, created_at
) VALUES (
  :imageId, :ownerType, :ownerId, :name, :role, :sourceFileId,
  :width, :height, :paletteAlgorithm, :dominantColor, :accentColor,
  :paletteSwatchesJson, :placeholder, :createdAt
)
ON CONFLICT(image_id) DO UPDATE SET
  owner_type = excluded.owner_type,
  owner_id = excluded.owner_id,
  name = excluded.name,
  role = excluded.role,
  source_file_id = excluded.source_file_id,
  width = excluded.width,
  height = excluded.height,
  palette_algorithm = excluded.palette_algorithm,
  dominant_color = excluded.dominant_color,
  accent_color = excluded.accent_color,
  palette_swatches_json = excluded.palette_swatches_json,
  placeholder = excluded.placeholder;
