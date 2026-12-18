---
"@streamist/api": patch
---

A library query that runs too long, such as a recursive WITH without an end, answers `query_timeout` instead of failing with a server error.
