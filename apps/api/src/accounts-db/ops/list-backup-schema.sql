SELECT type, name, tbl_name, sql
  FROM sqlite_schema
 WHERE name NOT LIKE 'sqlite\_%' ESCAPE '\' AND tbl_name NOT LIKE '\_cf\_%' ESCAPE '\'
 ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name;
