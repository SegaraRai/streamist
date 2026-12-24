---
"@streamist/api": patch
"@streamist/core": patch
---

Library queries (`query_library` and `streamist library query`) work again on instances that ran them before languages were added; they answered `query_timeout` to every query, however small. When a query's tables cannot be brought up to date with the library, the answer is now `query_unavailable`, which says that changing the query does not help.
