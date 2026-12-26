---
"@streamist/api": minor
"@streamist/cli": minor
"@streamist/core": minor
"@streamist/web": minor
---

Albums keep files such as rip logs, notes and booklets in PDF as attachments. The ones that come with an import are attached to its album, and may be up to 200 MB instead of 1 MB; a library repair attaches those of earlier imports. Attachments are part of an album's export of originals, and deleting one keeps it in the trash for 30 days. `streamist download` and `streamist link` take attachment IDs and `--attachments`, and agents find attachments with `get_collection` and `query_library` and download them with `get_media_links`.
