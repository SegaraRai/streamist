---
"@streamist/web": patch
"@streamist/cli": patch
---

When multiple CUE sheets in a folder reference the same audio (such as `Disc.cue` and `Disc.tag.cue`), the importer now selects the one with the most index points (breaking ties by metadata count) and reports the others as skipped. Text encoding is prompted only if the selected CUE sheet's encoding is ambiguous. Previously, this either failed or imported the same recording twice when the audio existed in two formats.
