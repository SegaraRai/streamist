---
"@streamist/api": patch
---

The transcoder moves to Containers managed by a Durable Object, because Cloudflare deprecated the scheduling it used before. The first deployment creates the application `<prefix>-transcoder-v2` and prints the command that deletes the old one.
