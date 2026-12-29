-- Neither table is indexed by path, so each is read once rather than per file.
SELECT account, path FROM file
EXCEPT SELECT account, path FROM track
EXCEPT SELECT account, path FROM track_image;
