UPDATE jobs
SET status = :status,
    payload = json_set(
      payload, '$.status', :status, '$.updatedAt', :updatedAtIso,
      '$.startedAt', CASE
        WHEN :status = 'running' AND json_extract(payload, '$.startedAt') IS NULL THEN :updatedAtIso
        ELSE json_extract(payload, '$.startedAt')
      END,
      '$.finishedAt', json(:finishedAtJson)
    ),
    updated_at = :updatedAt
WHERE job_id = :jobId;
