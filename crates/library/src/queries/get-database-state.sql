-- The first number follows other connections, the second one this connection.
-- @type others i64
SELECT (SELECT data_version FROM pragma_data_version) AS others, total_changes() AS own;
