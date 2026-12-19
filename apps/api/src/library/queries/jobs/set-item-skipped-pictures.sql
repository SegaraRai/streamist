UPDATE job_items
SET payload = json_set(payload, '$.skippedPictures', json(:skippedPicturesJson))
WHERE job_id = :jobId AND item_id = :itemId;
