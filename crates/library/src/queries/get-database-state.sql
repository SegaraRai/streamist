-- First column tracks changes from other connections (data_version); second tracks changes on this connection (total_changes).
-- @type others i64
SELECT (SELECT data_version FROM pragma_data_version) AS others, total_changes() AS own;
