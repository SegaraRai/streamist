Instructions for a coding agent: write the GitHub Release notes for Streamist {{tag}}, check
that the release is ready to publish, and report the result to the maintainer.

## Release state

The Release workflow ran on commit {{commit}} on `main` after the version pull request merged.
It has completed these steps:

1. It tested every component and built the release artifacts with signing.
2. It uploaded the CLI npm packages to the npm staging area. npm serves a staged version only
   after a maintainer approves it with 2FA, and the maintainer might not have approved it yet.
3. It created this draft with the native apps, the standalone CLI archives, and `SHA256SUMS.txt`.

The tag {{tag}} does not exist yet. GitHub creates it on commit {{commit}} when the maintainer
publishes the draft. A missing tag and a draft URL that starts with `untagged` are expected.

The Deploy workflow deploys the instance (the API and the web app) from every push to `main`, so
the instance already runs this version or a later commit. This release does not deploy it.
Other self-hosted instances deploy from the `stable` branch, which the request above this comment
moves to the release after publication. A prerelease does not move it.

## Tasks

1. Write the release notes as described in "Release notes", and replace the body of the draft.
2. Check the release state as described in "Release checks".
3. Report to the maintainer as described in "Report". Do not publish the draft until the
   maintainer tells you to.

## Release notes

{{range}}

Changelog sections:

{{changelogs}}

The links point to commit {{commit}}. Read every linked section before you write.

Follow these rules:

- Write in English for people who use Streamist. Follow the guidance in `AGENTS.md` at the root
  of the repository.
- Use only facts from the changelog sections. Do not add internal refactoring, tests, or CI
  changes.
- Read the code at commit {{commit}}, and run checks in the checkout when they help you confirm
  an entry. When the checkout does not contain the commit, fetch it from `origin`. Do not switch
  branches, and restore every file that you change for this check.
- When the code or a check disagrees with a changelog entry, do not correct the entry from your
  own conclusion. Describe the difference in your report to the maintainer.
- Every product shares one version, so several changelogs can describe the same change. Merge
  such entries and write each change once.
- Leave out the "Updated dependencies" lists.
- A minor version before 1.0 can break existing setups. List an entry under "Breaking changes"
  when it tells users to change configuration, commands, or stored data. Keep its migration step.
- Omit a heading that has no entries.
- Keep the "Downloads" and "Changelogs" sections as described below, at the end.
- The notes replace the whole body, including the request above this comment and the comment
  itself.

Start each entry with a scope label that names the part of Streamist where users see the change.
Choose the scope from the change itself, not from the package whose changelog lists it. Use these
labels, in this order, when they fit:

1. `Server`: the API and the web app of a self-hosted instance, and its deployment.
2. `Desktop`: the Windows app.
3. `Android`: the Android app.
4. `CLI`: `streamist` commands, their options, their output, and local transcoding.

When an entry changes several scopes in the same way, join their labels in the order above, such
as `**Desktop, Android:**`, and write the entry once. Within each heading, order entries by their
first label in the order above.

Use this structure:

```md
<One or two sentences that summarize the release for users.>

## Breaking changes

- **<Scope>:** <Change, followed by the migration step>

## Features

- **<Scope>:** <New capability>

## Fixes

- **<Scope>:** <Corrected behavior>

## Downloads

<A short list that names each attached file and who it is for: the Windows installer, the
portable Windows archive, the Android APK, and the standalone CLI archive for each platform.
Leave out `latest.json`, which only the installed apps read.
Mention that `npm install` of `@streamist/cli` installs the same CLI, and that
`SHA256SUMS.txt` lists the checksums.>

## Changelogs

<The existing list of links>
```

## Release checks

Check these conditions:

- npm serves version {{version}} of `@streamist/cli` and of every package under
  `packages/cli-native/`. Use `vp exec pnpm view <name>@{{version}} version`.
- The draft attaches the Windows installer, the portable Windows archive, the Android APK, a
  standalone CLI archive for every directory under `packages/cli-native/`, `latest.json`, and
  `SHA256SUMS.txt`. List them with `gh release view {{tag}} ` followed by the repository option
  for {{repository}} and the JSON field `assets`.
- The version in `packages/cli/package.json` at commit {{commit}} is {{version}}.

## Report

Report these items to the maintainer:

- The differences between the code and the changelog entries, if any.
- The result of each release check.
- The next action:
  - When npm does not serve a package, name the missing packages and stop. Ask the maintainer
    to approve the staged versions with `vp exec pnpm stage approve`, or on npmjs.com.
  - When the draft lacks an asset, name it and stop. The maintainer can rerun the Release
    workflow, which replaces the assets of the draft and keeps its notes.
  - Otherwise, propose that the maintainer let you publish the draft and, unless this is a
    prerelease, move `stable` to it.

Do not report an expected state, such as the missing tag, as a problem.
