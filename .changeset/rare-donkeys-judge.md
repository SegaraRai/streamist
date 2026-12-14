---
"@streamist/api": patch
---

Call the library Durable Object through typed RPC methods. Uploads that read the library first no longer fail because the snapshot request lacked its owner, and invalid requests report their errors as a zod error tree.
