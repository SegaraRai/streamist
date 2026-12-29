# Restoring a library

This guide brings a library back from one of the instance's daily backups. It is written for a coding
agent that works for the owner of the instance; a person can follow it too.

A restore loads a backup into a **new** library beside the one in use. You check it, and only then
switch the account over. The library the account had stays as it was, so you can switch back.

## Before you start

- **Is a restore needed?** Albums, tracks, artists and playlists that someone deleted are in the
  trash for 30 days. `streamist trash` and the Trash page bring them back without losing anything else.
- **What is lost.** The library returns to the time of the backup: every edit, import and play since
  then is missing from it, and so is anything done while you work. Ask the person to stop using
  Streamist until you are done. The playback queue starts empty after a switch.
- **What does not return.** Backups hold the databases, not the music. A file that is gone from the
  media bucket stays gone; the check in step 4 counts those.
- **Backups from before v0.11.0.** Loading one fails with `update to v0.11.0 first`. Check out the tag
  `v0.11.0` and convert a copy of it: load it with `loadBackup` and write it again with `backup`, over
  `node:sqlite` as that tag's `apps/api/tests/library-upgrade.test.ts` does. Upload the result beside
  the original under a new name.

**Ask the person** before step 5 and step 7, telling them the date of the backup and what the check
found. Never print the token.

## Steps

1. **Enable the endpoints.** Generate `STREAMIST_RESTORE_TOKEN` as 32 random bytes in hex, set it
   where the instance's other secrets are (a secret of the `production` environment, or
   `deploy/.env`), and deploy; see [README.md](README.md). Every request below needs
   `Authorization: Bearer <token>`, and those with a body `Content-Type: application/json`.

2. **Choose a backup.**

   ```http
   GET https://<hostname>/internal/restore/users/<username>
   ```

   answers the account's `id`, the `library` it uses, and its `backups`, the newest first. Note the
   library's `name`: you need it to go back. Take the last backup from before the damage.

3. **Load it** into a new library named `<id>:<label>`, with a label of your choice made of a–z, 0–9
   and hyphens, such as `2026-12-24`.

   ```http
   PUT https://<hostname>/internal/restore/users/<id>/libraries/<id>:<label>

   { "backup": "<key>" }
   ```

   It answers how many rows each table received. From now on the library in use deletes no files
   from the media bucket, so that the restored one finds them. If the connection drops, look with
   step 4: `ready` says whether the library is complete. If it stays `false`, delete that library
   (step 7) and load the backup under another label.

4. **Check it.**

   ```http
   GET https://<hostname>/internal/restore/users/<id>/libraries/<id>:<label>
   ```

   Compare `usage` with what the person expects, such as the number of tracks. In `check`,
   `missingSourceObjects` and `missingVariantObjects` count files the library names that the bucket no
   longer has. The same request for the library in use shows what it holds now.

5. **Switch the account over.**

   ```http
   POST https://<hostname>/internal/restore/users/<id>/libraries/<id>:<label>/activate

   {}
   ```

   Open pages and apps load the restored library by themselves; one that does not follows when it is
   reloaded. Have the person look at their library and play something.

   To go back, send the same request with the `name` from step 2. Sending it for the library in use
   changes nothing but lets its deletions go on: do that if you give up after step 3.

6. **Repair what the check found**, if anything, with `streamist library repair`. It can make missing
   converted files again from the originals. Files imported after the backup are still in the
   bucket, but the restored library does not know them; import them again.

7. **Clean up**, once the person is sure, which may be days later. This deletes the library they no
   longer use, and nothing brings it back:

   ```http
   DELETE https://<hostname>/internal/restore/users/<id>/libraries/<name>
   ```

8. **Disable the endpoints.** Remove `STREAMIST_RESTORE_TOKEN` and deploy again. The requests above
   must then answer 404; if they do not, delete the secret `RESTORE_TOKEN` from the API Worker.

## When the library in use does not answer

Steps 3 and 5 refuse with 503 if they cannot reach the library in use. Try again first. If it is
broken for good, add `"ignoreCurrent": true` to the body.

## The accounts database

Users, passkeys, sessions and connected apps are in the D1 database `<prefix>-accounts`. D1's Time
Travel takes it back to any minute of the last 30 days. Older states are SQL files in
`<prefix>-backups`, under `backups/production/global/d1/accounts/`: import one into an empty database.
Restore the accounts first if both are damaged, since it holds the name of each account's library.
After going back to a time when the instance ran a release before v0.11.0, deploy v0.11.0 before the
current release.
