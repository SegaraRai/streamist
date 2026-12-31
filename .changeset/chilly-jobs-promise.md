---
"@streamist/web": minor
"@streamist/native": minor
"@streamist/api": minor
"@streamist/cli": minor
---

The language of an album, a track or an artist now says that it is the language of its title or name, not of its lyrics: "Title language" and "Name language" in the edit dialogs, `titleLanguage` and `nameLanguage` for the CLI (`--set titleLanguage=ja`) and agents, and `title_language`, `title_language_from_album` and `name_language` in SQL queries. Commands and queries that use `language` have to be changed; what you have set is kept.
