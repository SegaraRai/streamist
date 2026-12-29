# Deploying an instance

This guide sets up your own Streamist instance on your Cloudflare account, and keeps it up to date.

You need a Cloudflare account on the Workers Paid plan with R2 enabled, and a domain on that account.
Cloudflare bills you for what the instance uses. Then choose:

- **Ask a coding agent** that can run commands on your computer to set it up, following this page. You
  choose the address, approve the sign-ins, and register your passkey.
- **Do it yourself.** Collect the values in [Settings](#settings), creating the keys as in step 5
  below, and follow [With GitHub Actions](#with-github-actions) (recommended, since updating is then
  one click) or [From a computer](#from-a-computer). Finish with the setup link in step 7.

Afterwards, see [Updating](#updating) and [Inviting others](#inviting-others).

## For coding agents

A person asked you to set up Streamist for them. They should only have to choose a hostname,
approve two sign-ins in their browser, and register a passkey. Work through these steps in
order and stop to ask whenever a step says so.

1. **Ask for the hostname and how to deploy**, together in one question, before anything else.
   The hostname is where the instance will be served, such as `streamist.example.com`; its
   domain must be a zone in their Cloudflare account. For the way to deploy, offer both and
   recommend the first:

   - **Fork and deploy with GitHub Actions (recommended).** Their fork deploys the latest
     release from its `stable` branch, so updating Streamist later is only syncing the fork.
   - **Deploy from this computer.** Faster to start, but every update means pulling and running
     the deploy again here.

2. **Check the tools.** The fork needs only Node.js, the Cloudflare CLI (`cf`), and the GitHub
   CLI (`gh`): GitHub Actions builds and deploys, so do not clone the repository or install its
   development tools. A deployment from a computer needs `git`, Node.js (the version in
   `package.json`), Vite+ (`vp`), and `cf`. Neither needs Docker. If a tool is missing, ask
   before installing it and ask which way they prefer, such as `npm install -g cf`,
   `pnpm add -g cf`, or `vp install -g cf`, or a package manager such as winget or Homebrew for
   `gh`.

3. **Sign in to Cloudflare.** Run `cf auth login --no-browser` and give them the link to approve.
   Tell them to opt in to **Account API Token Provisioning** on that page, so you can create the
   tokens in step 5. Then read `cf auth whoami`, `cf auth scopes` (it should list
   `account_api_tokens`), and `cf accounts list`; if they have several accounts, ask which one to
   use.

4. **Check the account.** The zone must be listed by `cf zones list`. Containers need the Workers
   Paid plan, and R2 must be enabled. Never buy or subscribe to anything: if something is
   missing, tell them what to enable and where in the Cloudflare dashboard, and wait.

5. **Create the secrets.** Generate `STREAMIST_BOOTSTRAP_TOKEN` as 32 random bytes in hex. Create
   account API tokens with `cf accounts tokens create`, looking up permission group IDs with
   `cf accounts tokens permission-groups list`. Cloudflare recommends account tokens over user
   tokens for integrations like these, because they outlive any one member of the account.

   - The media key: `Workers R2 Storage Bucket Item Write` on the `<prefix>-media` bucket only
     (resource `com.cloudflare.edge.r2.bucket.<account id>_default_<prefix>-media`). Its `id` is
     `STREAMIST_R2_ACCESS_KEY_ID` and the SHA-256 hex of its `value` is
     `STREAMIST_R2_SECRET_ACCESS_KEY`. The Worker keeps this key to sign media URLs.
   - For the fork, `CLOUDFLARE_API_TOKEN` for the workflow, which cannot use your `cf` sign-in,
     with the permissions in [Cloudflare API token](#cloudflare-api-token).

   Keep the two apart: the workflow token can deploy Workers and must never reach the Worker. If
   the sign-in lacks `account_api_tokens`, or they are not a Super Administrator of the account,
   ask them to create the tokens in the dashboard (Manage account > Account API tokens) and paste
   them to you. Never print a secret in your replies.

6. **Deploy**, following [With GitHub Actions](#with-github-actions) or
   [From a computer](#from-a-computer).

7. **Hand over the setup link.** A deployment from a computer prints it; reissue it there with
   `vp run @streamist/deploy#setup-link`. After the workflow deploys, issue it yourself (the
   workflow never prints it, since a public fork's logs are public):
   `curl -X POST -H "Authorization: Bearer <bootstrap token>" https://<hostname>/internal/setup-link`
   (`curl.exe` on Windows). The response's `url` is the link.
   The link works once for 24 hours. They open it, choose a username, and register a passkey;
   that account owns the instance.

8. **Offer the CLI.** Ask before installing `@streamist/cli` and how (see step 2), then run
   `streamist login https://<hostname>` and give them the sign-in link. Ask before looking
   through their folders; then suggest the folders that look like a music library, show
   `streamist upload <folder> --dry-run`, and upload only what they confirm. You can also offer
   to connect an MCP client to `https://<hostname>/mcp`.

## Settings

Every value comes from the environment (or `deploy/.env`), so a fork deploys without editing
source files.

| Variable                           | Required | Meaning                                                                                        |
| ---------------------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `STREAMIST_HOSTNAME`               | yes      | Public hostname for the web app and the API. Its zone must be in the account.                  |
| `CLOUDFLARE_ACCOUNT_ID`            | yes      | The Cloudflare account to deploy to.                                                           |
| `STREAMIST_BOOTSTRAP_TOKEN`        | yes      | Secret for the deployment's own calls to the instance, such as issuing the setup link.         |
| `STREAMIST_R2_ACCESS_KEY_ID`       | yes      | R2 S3 access key ID used to sign media URLs.                                                   |
| `STREAMIST_R2_SECRET_ACCESS_KEY`   | yes      | R2 S3 secret access key.                                                                       |
| `STREAMIST_PREFIX`                 | no       | Prefix of every resource name (default `streamist`). Use different ones for several instances. |
| `STREAMIST_LOCATION`               | no       | D1 and R2 location hint (default `apac`).                                                      |
| `STREAMIST_MIGRATION_IMPORT_TOKEN` | no       | Enables the library import endpoint ([docs/IMPORT.md](../docs/IMPORT.md)).                     |
| `STREAMIST_RESTORE_TOKEN`          | no       | Enables the endpoints that restore a backup ([RESTORE.md](RESTORE.md)).                        |
| `STREAMIST_TRANSCODER_IMAGE`       | no       | `build` to build the transcoder from its Dockerfile (needs Docker) instead of copying it.      |
| `STREAMIST_TRANSCODER_CONCURRENCY` | no       | Maximum concurrent transcoder Containers per account (default 8).                              |

Containers start on demand. Higher concurrency can shorten large imports and repairs.
While idle Containers wait to shut down, their memory and disk still count toward usage.

Resources are named `<prefix>-accounts`, `<prefix>-media`, `<prefix>-backups`,
`<prefix>-transform`, `<prefix>-transform-dlq`, `<prefix>-backup`, `<prefix>-transcoder-v2`, `<prefix>-api`, and
`<prefix>-web`, and the transcoder image is `<prefix>-transcoder`. Deployments create what is missing
and never delete anything; deleting an instance is a manual operation. One deployment is one instance
on one hostname; for a second instance in the same account, use another prefix and hostname.

The transcoder image is copied from Docker Hub (`segarai/streamist-transcoder`), tagged with the
content hash of its sources, to the account's Cloudflare registry. If a fork changes the transcoder,
no image matches and the deployment builds it from the Dockerfile, which needs Docker and the codec
sources (`git submodule update --init --depth 1`).

## With GitHub Actions

1. Fork `SegaraRai/streamist` (`gh repo fork SegaraRai/streamist --clone=false`) and enable Actions
   in the fork's Actions tab, since GitHub disables them for new forks (an agent asks the person to). Pass
   `--repo <owner>/streamist` to the `gh` commands below.
2. Create the `production` environment
   (`gh api --method PUT repos/<owner>/streamist/environments/production`) with variables `CLOUDFLARE_ACCOUNT_ID`,
   `STREAMIST_HOSTNAME`, and any optional settings, and secrets `CLOUDFLARE_API_TOKEN`,
   `STREAMIST_BOOTSTRAP_TOKEN`, `STREAMIST_R2_ACCESS_KEY_ID`, and
   `STREAMIST_R2_SECRET_ACCESS_KEY` (`gh variable set --env production`,
   `gh secret set --env production`).
3. Set the repository variable `STREAMIST_DEPLOY` to `true` (`gh variable set STREAMIST_DEPLOY`).
   Without it the workflows do nothing; the CLI, native app, and release jobs also stay off unless
   `STREAMIST_DISTRIBUTION` is `true`, which only the upstream repository needs.
4. Run the Deploy workflow (`gh workflow run deploy.yml --ref stable`) and wait for it
   (`gh run watch`).

### Cloudflare API token

`CLOUDFLARE_API_TOKEN` needs these permission groups (the names the API and
`cf accounts tokens permission-groups list` use; the dashboard shows Write as Edit):

| Resource            | Permission groups                                                                                                           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The account         | Workers Scripts Write, Workers KV Storage Write, D1 Write, Workers R2 Storage Write, Queues Write, Workers Containers Write |
| The hostname's zone | Zone Read, Workers Routes Write, DNS Write                                                                                  |

Durable Objects and Workflows have no permission groups of their own: Workers Scripts Write
covers them. Workers R2 Storage Write creates the buckets and sets their CORS and lifecycle
rules; the Worker's own media key is the separate bucket-scoped token from step 5.

## From a computer

Clone the repository, run `vp install`, and write the settings to `deploy/.env`, which Git
ignores. Keep that file: later deployments need the same secrets. Then run:

```sh
vp run @streamist/deploy#deploy
```

The deployment ends by printing the owner setup link while the instance has no owner.

## Updating

Streamist updates by deploying a newer revision of this repository. The `stable` branch is the
latest release. In a fork, sync it with upstream
(`gh repo sync <owner>/streamist --branch stable`, or Sync fork on GitHub); the push to `stable`
deploys. From a computer, pull `stable` and deploy again. Each deployment applies database
migrations, and library data is migrated by the instance itself, so no manual migration step exists.

The apps and the command line are updated separately, from GitHub Releases and npm.

### Updating from before v0.11.0

An instance older than v0.11.0 must be updated to v0.11.0 before anything newer. A newer revision
fails at "Apply D1 migrations" with `no such column`, before it changes the instance. In a clone of
the fork, fast-forward its `stable` branch to that release, and let it deploy:

```sh
git fetch https://github.com/SegaraRai/streamist tag v0.11.0
git push origin 'v0.11.0^{commit}:refs/heads/stable'
```

From a computer, check out the tag `v0.11.0` and deploy. Then open Streamist with each account, or
wait for the next daily backup, so that v0.11.0 also migrates the libraries, and update as usual.

### Deploying unreleased changes

`main` holds changes that are not released yet, and may break. To deploy it from a fork, set the
repository variable `STREAMIST_DEPLOY_BRANCH` to `main` and sync that branch instead.

Migrations are not undone, so never deploy a revision older than the one that runs. To return to
`stable`, wait until a release contains the revision you deployed, then delete the variable and sync
`stable`. If the fork has no `stable` branch, create it from upstream's.

## Restoring a backup

The instance backs up its databases every day and keeps the backups for 90 days. To bring a library
back, ask a coding agent to follow [RESTORE.md](RESTORE.md).

## Inviting others

The owner of the instance creates invitation links on the Instance page, or with `streamist invite`.
Each link lets one person register within seven days, and can fix their username. Everyone has a
library of their own.
