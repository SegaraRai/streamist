---
"@streamist/web": minor
"@streamist/cli": minor
"@streamist/api": minor
---

Merging albums now lets you remap each source disc's number on the target album so two single-disc albums do not get combined onto disc 1. The merge dialog suggests unused disc numbers when track numbers conflict; the CLI accepts `streamist album merge SOURCE TARGET --disc 1:2`, and agents pass `discNumbers`. Each disc's title and catalog number move with it, and when both albums define metadata for the same disc number, missing fields are filled in rather than dropped. Files that finish importing after the merge, and tracks restored from the trash, get the remapped disc numbers too.
