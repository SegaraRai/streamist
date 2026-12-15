---
"@streamist/api": minor
"@streamist/core": minor
"@streamist/web": minor
"@streamist/cli": minor
"@streamist/native": minor
---

Scopes are redesigned: `account:write` edits the display name and language, `signins:read` lists signed-in browsers, connected apps and passkey names, and `signins:write` signs out browsers and renames or disconnects apps; `account:read` is gone, `account:write` no longer reaches passkeys or sessions, and every token reads who it signs in as. The CLI and MCP clients can now be allowed to manage sign-ins: `streamist signins` lists them and renames, disconnects or signs them out, and MCP and WebMCP offer `list_signins`, `rename_app`, `disconnect_app` and `sign_out_browser`. Passkeys are added, renamed and removed only in a browser; the native apps list them. Sign in again in the CLI, the apps and MCP clients.
