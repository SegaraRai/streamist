---
"@streamist/web": patch
"@streamist/cli": patch
"@streamist/api": patch
---

Artist and album merge previews are now requested with `POST`, like the other previews. Update the CLI and the apps along with the server: older ones can no longer preview a merge. An agent whose artist merge preview is refused now gets the reason.
