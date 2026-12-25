---
"@streamist/api": minor
---

Forks deploy from the new `stable` branch, which holds the latest release, instead of `main`. A fork made before this version stops deploying when it syncs `main`: create `stable` in it from upstream's, make it the default branch, and sync that one from now on. To keep deploying unreleased changes, set the repository variable `STREAMIST_DEPLOY_BRANCH` to `main`.
