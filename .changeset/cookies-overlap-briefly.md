---
"@streamist/api": patch
---

Connecting an app no longer fails now and then with "Your session has expired" while you are signed in. It happened in Chrome when the browser renewed its session cookie at the same moment; the replaced cookie now works for one more minute. Images and track details that failed to load for the same reason are fixed too.
