# Deploying an instance

One deployment is one Streamist instance in one Cloudflare account. The Workers are described by
`apps/api/cloudflare.config.ts` and `apps/web/cloudflare.config.ts` and deployed with the
[Cloudflare CLI](https://developers.cloudflare.com/cf/) (`cf`). `setup.ts` creates what those
files cannot describe: the D1 database and its migrations, R2 buckets with their CORS and
lifecycle rules, and the transform queues. It creates missing resources, replaces bucket rules
with the declared ones and never deletes anything. Deleting an instance is a manual operation.

## Settings

Every value comes from the environment, so a fork deploys without editing source files.

| Variable                        | Required | Meaning                                                                                                           |
| ------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------- |
| `STREAMIST_HOSTNAME`            | yes      | Public hostname for the web app and the API, such as `streamist.example.com`. Its zone must be in the account.    |
| `STREAMIST_PREFIX`              | no       | Prefix of every resource name (default `streamist`). Use different prefixes for several instances in one account. |
| `STREAMIST_LOCATION`            | no       | D1 and R2 location hint (default `apac`).                                                                         |
| `STREAMIST_ANDROID_PACKAGE`     | no       | Android package allowed to use app links (default `app.streamist.player`).                                        |
| `STREAMIST_ANDROID_CERT_SHA256` | no       | Android signing certificate fingerprints, comma-separated.                                                        |

Resources are named `<prefix>-accounts`, `<prefix>-media`, `<prefix>-backups`,
`<prefix>-transform`, `<prefix>-transform-dlq`, `<prefix>-transcoder`, `<prefix>-api` and
`<prefix>-web`. The KV namespace is created by `cf deploy` on the first deploy.

Worker secrets: `BOOTSTRAP_TOKEN` (creates the first account and authorizes internal endpoints),
`MIGRATION_IMPORT_TOKEN`, and the R2 S3 credentials `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` and
`R2_SECRET_ACCESS_KEY` used to sign media URLs.

## GitHub Actions

`.github/workflows/deploy.yml` runs the Test workflow and then deploys, on every push to `main` and
on demand. Create a GitHub
environment named `production` with:

- variables `CLOUDFLARE_ACCOUNT_ID`, `STREAMIST_HOSTNAME` and any optional settings above;
- secrets `CLOUDFLARE_API_TOKEN`, `STREAMIST_BOOTSTRAP_TOKEN`, `STREAMIST_MIGRATION_IMPORT_TOKEN`,
  `STREAMIST_R2_ACCESS_KEY_ID` and `STREAMIST_R2_SECRET_ACCESS_KEY`.

The API token needs Workers Scripts, Workers KV, D1, Workers R2 Storage, Queues, Workflows,
Containers and Durable Objects edit permissions on the account, and Workers Routes and DNS edit
permissions on the hostname's zone.

The workflow runs `setup.ts`, deploys the API Worker with the transcoder Container, waits for the
Container rollout, deploys the web Worker, smoke-tests the hostname, and only then marks media
processing ready for the new API release.

## From a computer

Requires Node.js, Docker (for the transcoder image) and `cf` signed in to the account
(`vp exec cf auth login`, run in `deploy`).

```powershell
$env:STREAMIST_HOSTNAME = "streamist.example.com"
vp run @streamist/core#build
vp run @streamist/deploy#setup
cd apps/api; vp exec cf deploy --secrets-file $env:TEMP\streamist-api-secrets.json; cd ../..
cd apps/web; vp exec cf deploy; cd ../..
```

Keep the secrets file outside the repository and delete it afterwards. Then mark media processing ready as the workflow
does, by posting `{"releaseId":"local","state":"ready"}` to `/internal/deployment/readiness`
with the bootstrap token.
