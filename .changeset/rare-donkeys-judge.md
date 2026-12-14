---
"@streamist/api": patch
---

Call the library Durable Object through typed RPC methods. Uploads that read the library first no longer fail because the snapshot request lacked its owner, and the library's refusals all answer as `{ error: { message, status } }`, with validation issues as a zod error tree in `details`.
