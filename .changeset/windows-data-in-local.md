---
"@streamist/native": patch
---

The Windows app keeps its data, including the music saved offline, in `%LOCALAPPDATA%\app.streamist.player\data` instead of `%APPDATA%`, which Windows can synchronize between PCs. The first start after the update moves what is there. A folder that you chose for the saved music stays where it is.
