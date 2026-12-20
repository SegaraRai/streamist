SELECT type, name, tbl_name, sql
FROM sqlite_schema
WHERE name NOT LIKE 'sqlite\_%' ESCAPE '\'
  AND tbl_name NOT LIKE '\_cf\_%' ESCAPE '\'
  AND tbl_name NOT LIKE '\_\_cf\_%' ESCAPE '\'
ORDER BY type, name;
