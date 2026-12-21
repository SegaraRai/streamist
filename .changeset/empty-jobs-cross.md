---
"@streamist/core": minor
"@streamist/api": minor
"@streamist/web": minor
---

MCP uploads take files up to the 2 GiB upload limit: prepare_import_upload and prepare_image_upload answer with a URL for each 64 MiB part of a large file, finish_import_upload and finish_image_upload take the parts' ETags, and renew_upload_urls signs URLs that expired again. The files of an import may be uploaded in any order, as committing binds audio to the FILE lines of its CUE sheet by name, so the upload tools no longer ask for a CUE binding, a kind or a media type, which the file name gives. Images uploaded without a name take their file name without its extension, as the CLI already did. A SHA-256 given only when finishing an upload is now checked against the file as well, not only one given when preparing it.
