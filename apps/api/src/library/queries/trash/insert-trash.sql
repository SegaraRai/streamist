INSERT INTO trash(
  trash_id, kind, subject_id, name, track_count, image_count, byte_size,
  deleted_at, purge_at, snapshot
) VALUES (
  :trashId, :kind, :subjectId, :name, :trackCount, :imageCount, :byteSize,
  :deletedAt, :purgeAt, :snapshot
);
