---
"@streamist/api": patch
"@streamist/cli": patch
---

A short failure of the database no longer signs out an app, CLI or agent that renews its sign-in just then. The CLI tells such a failure from a sign-in that has ended.
