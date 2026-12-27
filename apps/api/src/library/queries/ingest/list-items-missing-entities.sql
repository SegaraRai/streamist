SELECT DISTINCT e.item_id
FROM ingest_expectations AS e
JOIN job_items AS ji ON ji.item_id = e.item_id
JOIN jobs AS j ON j.job_id = ji.job_id
JOIN json_each(e.entities) AS expected
WHERE ji.status = 'succeeded'
  AND j.status IN ('succeeded', 'partially_succeeded')
  AND NOT EXISTS (
    SELECT 1
    FROM records AS x
    WHERE x.id = json_extract(expected.value, '$[1]')
  );
