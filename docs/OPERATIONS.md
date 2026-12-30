# Operations

## Branches and deployment

Development takes place on `main`, which the upstream instance deploys. `stable` tracks the
latest release and is the branch that forks deploy; it is set as the default branch on GitHub so
forks, clones, and the README reflect released code. `stable` advances only via fast-forward to a
commit on `main` when a release is published—there are no backports, so fixes reach `stable` in
the next release. Configure a branch protection ruleset to block deletion and force-pushes on
both branches explicitly by name rather than targeting only the default branch.

Every deployment runs `vp run @streamist/deploy#deploy`, whether triggered by the Deploy workflow
on a push to the configured branch or run manually by a self-hoster. It copies the transcoder
image to the account's Cloudflare registry, builds and verifies both Workers locally, runs
`deploy/src/bin/setup.ts`, deploys the prebuilt API Worker with the transcoder Container, deploys
the prebuilt web Worker, and checks the public hostname. Media processing is only marked ready
for a new API release after the authenticated `/internal/transcoder/healthz` check succeeds;
until then, imports wait. The web pages are requested after that, so a failure there fails the
deployment without holding up imports.
See [deploy/README.md](../deploy/README.md) for instance settings, secrets, and token
permissions.

Workflows are gated by repository variables so forks do not accidentally run upstream
distribution jobs:

| Variable                      | Enables                                                                     |
| ----------------------------- | --------------------------------------------------------------------------- |
| `STREAMIST_DEPLOY=true`       | Deploying the instance from the `production` environment                    |
| `STREAMIST_DISTRIBUTION=true` | Native app tests, the transcoder image, client builds, versioning, releases |

Upstream enables both variables. `STREAMIST_DEPLOY_BRANCH` specifies which branch deploys
(defaulting to `stable`, set to `main` upstream). Distribution jobs run only on `main`.

The transcoder image is tagged with the transcoder's content hash and pushed once per hash to
`segarai/streamist-transcoder`, which must stay public so that deployments can copy it.

Because workflow logs on public forks are publicly visible, CI never prints the owner setup link;
the operator or agent who deployed generates it with `vp run @streamist/deploy#setup-link`.

Updates to `cf`, the Worker compatibility date, and Container base-image digests must each be
made in dedicated commits.

## Stateful resources

D1, R2, KV, Durable Objects, and Queues have fixed names derived from `STREAMIST_PREFIX`.
Neither `setup.ts` nor `cf deploy` deletes them; removing an instance is a manual, explicitly
approved operation. Durable Object classes are live exports: never mark one `deleted` or
`renamed` without an approved migration plan, because Cloudflare deletes the data.

Rate limiting namespaces have numeric IDs derived from `STREAMIST_PREFIX` (see
`rateLimitNamespaces` in `deploy/instance.ts`); they hold only counters and need no cleanup.

Containers must keep at least 3 GiB of memory per vCPU and at most 2 GB of disk per GiB of
memory, or Cloudflare accepts the configuration but never schedules it.

`TranscoderContainer` manages its own Container lifecycle using the `durable-object` scheduling
policy, so deployments do not interrupt running Containers; each Container is replaced before its
next job. Instances originally deployed on v0.2.1 or earlier still have an unused
Cloudflare-scheduled application named `<prefix>-transcoder`. Deployment output prints the
command to delete it; keep it until imports are verified, because rolling back to an earlier
revision still requires it. Keep the empty `Transcoder` class exported from the Worker, as
removing it deletes the namespace referenced by that application.

Do not add a separate API hostname: `/api/*` and the other API paths are routed to the API Worker
on the public hostname already.

## Data

Import, deletion, and reconciliation commands default to validation or dry-run, and every
destructive command requires an explicit environment, account, and confirmation flag.

The API Worker backs up the account database and every Library Durable Object daily at 03:15 UTC
as immutable snapshots in `<prefix>-backups`. Each library backup is a single gzipped JSON file
containing the schema and all rows. An R2 lifecycle rule configured by `setup.ts` expires backups
after 90 days; Durable Object point-in-time recovery covers shorter windows. Libraries that fail,
for example because a deployment restarts them, are tried again up to twice. Each run is logged
in the `backup_runs` table, and the instance owner can inspect the latest run on the Instance
page, via `streamist backups`, or via the `get_backup_status` agent tool.

The owner can also start a backup there, with `streamist backups run`, or with the `start_backup`
agent tool, for example before a risky deployment. It runs in the `<prefix>-backup` Workflow and is
stored like a daily one. It is refused while another backup runs, and from 15 minutes before the
daily one until 5 minutes after it: a library drops the backup it is still sending when it makes
another.

See [deploy/RESTORE.md](../deploy/RESTORE.md) for restoring a library from a backup. The media
bucket is not backed up: backups store file keys and metadata, not the media objects themselves.

## Versions and releases

The server, the native apps, the CLI, and the private shared packages (`@streamist/core`,
`@streamist/client`) share one version: `versioning.fixed` in `pnpm-workspace.yaml` lists them all.
Record each user-observable change with `vp exec pnpm change`.
`vp run @streamist/tool-release#version sync` copies the version to `tauri.conf.json`, `Cargo.toml`,
and `Cargo.lock`; `vp run check` verifies that all versions match.
Never edit a version by hand or push a `v*` tag.

1. A push to `main` with change intents updates the version pull request (`version/main`).
2. The version pull request runs the Release workflow, which tests and builds without signing.
3. Merging it deploys the new version and runs Release again: it stages `@streamist/cli` and its
   platform packages on npm and drafts a GitHub Release with the native apps, standalone CLI
   archives, `latest.json`, `SHA256SUMS.txt`, and build provenance. Installed apps read
   `latest.json` of the latest release, so publishing the draft offers them the update.
4. A maintainer approves the staged npm versions with `vp exec pnpm stage approve`.
5. The draft release body contains instructions for a coding agent: run it in a local checkout to
   generate release notes from the changelog sections, verify the npm packages and release assets,
   and publish the draft upon approval. Publishing creates the `v<version>` tag. The agent then
   pushes the release commit to `stable`, making the release available to forks. If you publish
   manually on GitHub instead, push `stable` yourself:
   `git push origin <release commit>:refs/heads/stable`.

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

It also stores the Windows app update signing key (`STREAMIST_UPDATER_PRIVATE_KEY`,
`STREAMIST_UPDATER_PRIVATE_KEY_PASSWORD`), generated with `tauri signer generate` and backed up
the same way; its public key is configured in `plugins.updater.pubkey` in
`tauri.production.conf.json`. Installed apps only accept updates signed with the key compiled into
them—if the key is lost, users must install the next version manually.

The Deploy workflow publishes the transcoder image from the `docker-release` environment, with
variable `DOCKERHUB_USERNAME` and secret `DOCKERHUB_TOKEN` (a Docker Hub access token with
Read & Write on the repository). Limit its deployment branches to `main`.

The Release workflow stages npm packages from the `npm-release` environment using OIDC provenance
without a long-lived token: each npm package lists `release.yml` and that environment as its
trusted publisher. Because npm requires a package to exist before configuring a trusted publisher,
publish a placeholder version of any new package and configure its trusted publisher before its
first release.

## GitHub Actions

`.github/workflows/actions.lock` pins every action to a commit, including those used by the
repository's own actions (referenced as `$/.github/actions/...`). After changing an action
reference, run `gh actions-lock` and commit the lockfile. Rust comes from `rust-toolchain.toml`
through `rustup`, not from a setup action.

Secrets live only in Cloudflare and in GitHub environment secrets, never in source, `.env`
examples, command output, or logs.
