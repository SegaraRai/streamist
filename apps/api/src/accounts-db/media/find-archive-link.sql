SELECT link.user_id, link.profile_id, link.request,
       users.display_name, users.durable_object_name
FROM media_archive_links AS link
JOIN users ON users.id = link.user_id
WHERE link.token_hash = :tokenHash AND link.expires_at > :now;
