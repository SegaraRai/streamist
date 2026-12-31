---
"@streamist/web": minor
"@streamist/cli": minor
"@streamist/api": minor
---

Importing files from multiple albums at once now creates a separate album for each instead of combining all tracks into one. The Import page and `streamist upload` read album title and album artist tags from loose audio files (without a CUE sheet) and match lyrics files by track filename. Ambiguous companion files (artwork, rip logs, notes) are skipped when multiple albums are detected and reported so you can add them on each album's page. `streamist upload` also no longer silently skips unmatched lyrics files: single-album imports now attach them to the album.
