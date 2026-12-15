---
"@streamist/web": patch
"@streamist/api": patch
---

Exporting the files of an album, artist, or playlist now saves one ZIP archive instead of a download per track. The server streams it as it reads the files, without compressing them, so the download starts at once and shows its full size. Albums come in a folder of numbered tracks with their artwork, artists as a folder of their albums, and playlists in their own order. Names keep their own characters, and archives of 4 GB or more open in any tool that reads Zip64. Playlists can now export their files too.
