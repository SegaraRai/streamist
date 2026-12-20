UPDATE library_state
SET last_repair_json = :lastRepairJson
WHERE singleton = 1;
