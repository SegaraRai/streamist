---
"@streamist/api": patch
"@streamist/web": patch
"@streamist/cli": patch
---

Albums, tracks and artists can carry the language their names are written in, such as ja or zh-Hant. The edit dialogs, the CLI (--set language=ja) and agents set it; a track left unset follows its album, and anything unset is still guessed from its text. Titles use it to break lines and choose glyphs.
