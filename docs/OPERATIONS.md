# Operations

## Branches and deployment

Development happens on `main`, which the upstream instance deploys. `stable` is the latest release,
which forks deploy. It is the default branch on GitHub, so that forks, clones, and the README show
released code. Only publishing a release moves it, always by fast-forward to a commit of `main`;
there are no backports, so a fix reaches it with the next release. A ruleset must protect both
branches from deletion and force pushes, by name rather than as the default branch.

Deployment is `vp run @streamist/deploy#deploy` everywhere: the Deploy workflow runs it for every
push to the branch that the instance follows, and self-hosters may run it from a computer. It copies
the transcoder image to the account's Cloudflare registry, builds and verifies both Workers locally,
runs `deploy/src/bin/setup.ts`, deploys the prebuilt API Worker with the transcoder Container, deploys
the prebuilt web Worker, and smoke-tests the hostname. Only after the authenticated
`/internal/transcoder/healthz` passes is media processing marked ready for the new API release; API and
web health alone do not prove that transcoding can start. Instance settings, secrets, and token
permissions are in [deploy/README.md](../deploy/README.md).

Workflows act only where repository variables opt in, so forks never run upstream's distribution jobs:

| Variable                      | Enables                                                                     |
| ----------------------------- | --------------------------------------------------------------------------- |
| `STREAMIST_DEPLOY=true`       | Deploying the instance from the `production` environment                    |
| `STREAMIST_DISTRIBUTION=true` | Native app tests, the transcoder image, client builds, versioning, releases |

Upstream sets both. `STREAMIST_DEPLOY_BRANCH` names the branch that is deployed: `stable` if it is
not set, and `main` upstream. Distribution jobs run only for `main`.

The transcoder image is tagged with the transcoder's content hash and pushed once per hash to
`segarai/streamist-transcoder`, which must stay public so that deployments can copy it.

Workflow logs of a public fork are public, so CI never prints the owner setup link; the agent or
person who deployed issues it with `vp run @streamist/deploy#setup-link`.

`cf`, the Worker compatibility date, and Container base-image digests change only in commits of
their own.

## Stateful resources

D1, R2, KV, Durable Objects, and Queues have fixed names derived from `STREAMIST_PREFIX`.
Neither `setup.ts` nor `cf deploy` deletes them; removing an instance is a manual, explicitly
approved operation. Durable Object classes are live exports: never mark one `deleted` or
`renamed` without an approved migration plan, because Cloudflare deletes the data.

Rate limiting namespaces have numeric IDs derived from `STREAMIST_PREFIX` (see
`rateLimitNamespaces` in `deploy/instance.ts`); they hold only counters and need no cleanup.

Containers must keep at least 3 GiB of memory per vCPU and at most 2 GB of disk per GiB of
memory, or Cloudflare accepts the configuration but never schedules it.

`TranscoderContainer` starts and stops its Containers itself (the `durable-object` scheduling
policy), so a deployment does not replace running ones: each is replaced before its next job.
Instances deployed from v0.2.1 or earlier also have an unused application named `<prefix>-transcoder`,
which Cloudflare scheduled. A deployment prints the command that deletes it; keep it until imports
work, because a rollback to an earlier revision uses it again. The empty `Transcoder` class stays in
the Worker, as removing it deletes the namespace that application refers to.

Do not add a separate API hostname: `/api/*` and the other API paths are routed to the API Worker
on the public hostname already.

## Data

Import, deletion, and reconciliation commands default to validation or dry-run, and every
destructive command requires an explicit environment, account, and confirmation flag.

The API Worker backs up the account database and every Library Durable Object daily at 03:15 UTC
to immutable generations in `<prefix>-backups`. A library is one gzipped JSON file with the schema
and every row. An R2 lifecycle rule that `setup.ts` sets deletes them after 90 days; Durable Object
point-in-time recovery covers the short term. Each run is recorded in the `backup_runs` table; the
instance owner sees the latest one on the Instance page, with `streamist backups`, or through the
`get_backup_status` agent tool.

[deploy/RESTORE.md](../deploy/RESTORE.md) restores a library from a backup. The media bucket is not
backed up: a backup holds the names of the files, not the files.

## Versions and releases

The server, the native apps, the CLI, and the private shared packages (`@streamist/core`,
`@streamist/client`) share one version: `versioning.fixed` in `pnpm-workspace.yaml` lists them all.
Record each user-observable change with `vp exec pnpm change`.
`vp run @streamist/tool-release#version sync` copies the version to `tauri.conf.json`, `Cargo.toml`,
and `Cargo.lock`; `vp run check` verifies that they agree.
Never edit a version by hand or push a `v*` tag.

1. A push to `main` with change intents updates the version pull request (`version/main`).
2. The version pull request runs the Release workflow, which tests and builds without signing.
3. Merging it deploys the new version and runs Release again: it stages `@streamist/cli` and its
   platform packages on npm and drafts a GitHub Release with the native apps, standalone CLI
   archives, `latest.json`, `SHA256SUMS.txt`, and build provenance. Installed apps read
   `latest.json` of the latest release, so publishing the draft offers them the update.
4. A maintainer approves the staged npm versions with `vp exec pnpm stage approve`.
5. The draft's body holds a request for a coding agent: give it to an agent in a checkout, which
   writes the notes from the changelog sections, checks npm and the assets, and publishes the
   draft when told to. Publishing creates the `v<version>` tag. The agent then pushes the release
   commit to `stable`, which offers the version to forks. After publishing on GitHub instead, push
   it yourself: `git push origin <release commit>:refs/heads/stable`.

A prerelease version stages under the npm `next` tag, drafts a GitHub prerelease, and does not move
`stable`.

Release IDs of the Web, API, transcoder, and native builds are content hashes from
`tools/ci/src/fingerprints.ts`, never commit SHAs or timestamps; CI uses the same hashes to skip
components that already passed.

## Signing and registries

The `release` environment holds the Android signing key (`STREAMIST_ANDROID_KEYSTORE_B64`,
`STREAMIST_ANDROID_KEYSTORE_PASSWORD`, `STREAMIST_ANDROID_KEY_ALIAS`,
`STREAMIST_ANDROID_KEY_PASSWORD`). Generate it under the ignored `apps/native/.signing` and back
it up in a password manager as well. Never replace the key of an installed package without an
uninstall boundary.

It also holds the key that signs updates of the Windows app (`STREAMIST_UPDATER_PRIVATE_KEY`,
`STREAMIST_UPDATER_PRIVATE_KEY_PASSWORD`), kept and backed up in the same way. It is made with
`tauri signer generate`, and its public half is `plugins.updater.pubkey` in
`tauri.production.conf.json`. Installed apps accept only updates signed with the key they were
built with: after losing it, every user has to install the next version by hand.

The Deploy workflow publishes the transcoder image from the `docker-release` environment, with
variable `DOCKERHUB_USERNAME` and secret `DOCKERHUB_TOKEN` (a Docker Hub access token with
Read & Write on the repository). Limit its deployment branches to `main`.

The Release workflow stages the npm packages from the `npm-release` environment with provenance
and without a token: each package on npm names `release.yml` and that environment as its trusted
publisher. npm can trust a workflow only for a package that exists, so publish a placeholder of a
new package and configure its trusted publisher before the first release that includes it.

## GitHub Actions

`.github/workflows/actions.lock` pins every action to a commit, including those used by the
repository's own actions (referenced as `$/.github/actions/...`). After changing an action
reference, run `gh actions-lock` and commit the lockfile. Rust comes from `rust-toolchain.toml`
through `rustup`, not from a setup action.

Secrets live only in Cloudflare and in GitHub environment secrets, never in source, `.env`
examples, command output, or logs.
