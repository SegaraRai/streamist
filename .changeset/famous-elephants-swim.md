---
"@streamist/api": patch
"@streamist/web": patch
---

A link can no longer send a signed-in user straight to another site through the sign-in of a third-party MCP client. When such a client sends an invalid authorization request, Streamist now shows the error page instead of returning to the client.
