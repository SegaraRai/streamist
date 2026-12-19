DELETE FROM media_archive_links
WHERE expires_at <= :now;
