---
"@streamist/api": minor
"@streamist/core": minor
"@streamist/cli": minor
---

Imports now take lyrics and BPM from file tags, credit every artist, composer and lyricist when a file names several, and keep the line breaks in comments. Artists and other names in MP3 files that give several values are no longer dropped, and data that iTunes hides in comments is no longer imported as a comment. All text tags of a file are also kept, so that later versions can use more of them without reading your files again.
