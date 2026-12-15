---
"@streamist/api": minor
"@streamist/core": minor
"@streamist/web": minor
"@streamist/native": minor
"@streamist/cli": minor
---

CUE sheets are read in more text encodings: UTF-16 without a byte order mark, EUC-JP, GBK, Big5, EUC-KR and Windows-1252, besides UTF-8, UTF-16 with a byte order mark and Shift_JIS. When a sheet reads plausibly in more than one, the importer asks which encoding is right and previews each; the CLI stops and lists them, and `--cue-encoding` chooses one.
