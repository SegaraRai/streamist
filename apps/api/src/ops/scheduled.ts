import { forgetUnusedClientMetadata, unusedClientMetadataCutoff } from "../auth/client-metadata.ts";
import { forgetExpiredGrants } from "../auth/grants.ts";
import type { Env } from "../env.ts";
import { cleanupStaleUploads } from "../uploads/uploads.ts";
import { BACKUP_SCHEDULE, runScheduledBackups } from "./backups.ts";

/** Expires credentials, export links and stale uploads, and runs the daily backup. */
export async function runScheduledMaintenance(
  controller: ScheduledController,
  env: Env,
): Promise<void> {
  const now = Date.now();
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.ACCOUNTS.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").bind(now),
    env.ACCOUNTS.prepare("DELETE FROM oauth_authorization_requests WHERE expires_at <= ?").bind(
      now,
    ),
    env.ACCOUNTS.prepare("DELETE FROM oauth_authorization_codes WHERE expires_at <= ?").bind(now),
    env.ACCOUNTS.prepare("DELETE FROM oauth_access_tokens WHERE expires_at <= ?").bind(now),
    env.ACCOUNTS.prepare("DELETE FROM oauth_refresh_tokens WHERE expires_at <= ?").bind(now),
    env.ACCOUNTS.prepare("DELETE FROM media_archive_links WHERE expires_at <= ?").bind(now),
    env.ACCOUNTS.prepare(forgetExpiredGrants),
    env.ACCOUNTS.prepare(forgetUnusedClientMetadata).bind(unusedClientMetadataCutoff(now)),
  ]);
  await cleanupStaleUploads(env);
  if (controller.cron === BACKUP_SCHEDULE) {
    await runScheduledBackups(env, controller.scheduledTime);
  }
}
