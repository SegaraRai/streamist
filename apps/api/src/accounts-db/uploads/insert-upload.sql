INSERT INTO uploads
  (source_file_id, user_id, source_id, object_key, upload_id, filename,
   kind, media_type, byte_size, expected_sha256, image_owner, cue_binding, text_encoding, attachment,
   status, created_at, last_activity_at)
VALUES
  (:sourceFileId, :userId, :sourceId, :objectKey, :uploadId, :filename,
   :kind, :mediaType, :byteSize, :expectedSha256, :imageOwner, :cueBinding, :textEncoding, :attachment,
   'pending', :now, :now);
