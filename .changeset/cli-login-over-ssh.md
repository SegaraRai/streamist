---
"@streamist/cli": minor
"@streamist/api": minor
"@streamist/web": minor
---

`streamist login` works over SSH: approve the sign-in in a browser on any computer and paste the code it shows into the terminal. `--code` does the same where the CLI cannot tell, such as in a container. The server must be updated too.

On Linux without a Secret Service, such as most servers and containers, the CLI now keeps the sign-in in a file that only your user can read, and says so. It used to be kept where it could disappear when the connection ended. Sign in once more there after updating.
