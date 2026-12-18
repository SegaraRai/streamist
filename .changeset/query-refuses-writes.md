---
"@streamist/core": patch
"@streamist/api": patch
---

Library queries refuse a statement that writes even when it starts with WITH, such as `WITH x AS (SELECT 1) DELETE FROM tags`, instead of running it and rolling it back.
