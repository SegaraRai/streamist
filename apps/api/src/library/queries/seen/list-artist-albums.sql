SELECT DISTINCT album.id
FROM album_credits AS credit JOIN seen_albums AS album ON album.id = credit.album_id
WHERE credit.artist_id = :artistId AND album.profile_id = :profileId;
