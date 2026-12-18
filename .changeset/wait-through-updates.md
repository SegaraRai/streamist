---
"@streamist/core": patch
"@streamist/client": patch
"@streamist/cli": patch
"@streamist/web": patch
---

Uploads and other requests no longer fail while the server is being updated. The web app and the CLI wait for the update, up to ten minutes, and send the request again; the web app says that it is waiting.
