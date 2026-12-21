---
"@streamist/core": minor
"@streamist/cli": minor
"@streamist/web": patch
"@streamist/native": patch
"@streamist/api": patch
---

The CLI and MCP tools can act as a managed profile. `--profile NAME`, `STREAMIST_PROFILE` or `streamist profile use NAME` choose one for the CLI, and the MCP tools that read the library or control playback take a `profile` argument and say which profile answered; both act as the owner otherwise. `list_profiles` also returns the profile tools use by default, and `streamist profile list` marks it.
