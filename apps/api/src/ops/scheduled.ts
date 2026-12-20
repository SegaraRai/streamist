import { batch } from "reylo";

import deleteExpiredArchiveLinks from "../accounts-db/ops/delete-expired-archive-links.sql";
import deleteExpiredAuthChallenges from "../accounts-db/ops/delete-expired-auth-challenges.sql";
import deleteExpiredOauthAccessTokens from "../accounts-db/ops/delete-expired-oauth-access-tokens.sql";
import deleteExpiredOauthCodes from "../accounts-db/ops/delete-expired-oauth-codes.sql";
import deleteExpiredOauthRefreshTokens from "../accounts-db/ops/delete-expired-oauth-refresh-tokens.sql";
import deleteExpiredOauthRequests from "../accounts-db/ops/delete-expired-oauth-requests.sql";
import deleteExpiredSessions from "../accounts-db/ops/delete-expired-sessions.sql";
import forgetExpiredGrants from "../accounts-db/ops/forget-expired-grants.sql";
import listBackupUsers from "../accounts-db/ops/list-backup-users.sql";
import {
  forgetUnusedClientMetadataQuery,
  unusedClientMetadataCutoff,
} from "../auth/client-metadata.ts";
import type { Env } from "../env.ts";
import { cleanupStaleUploads } from "../uploads/uploads.ts";
import { BACKUP_SCHEDULE, runScheduledBackups } from "./backups.ts";
import { diagnosticError } from "./diagnostics.ts";
import { structuredLog } from "./observability.ts";

/** Weekly dry-run integrity check; matches `apps/api/cloudflare.config.ts`. */
export const WEEKLY_CHECK_SCHEDULE = "30 3 * * SUN";

async function runScheduledLibraryChecks(env: Env): Promise<void> {
  const users = await listBackupUsers.run(env.ACCOUNTS);
  for (const user of users) {
    const userId = user.id;
    if (!userId) {
      continue;
    }
    try {
      await env.LIBRARIES.getByName(user.durable_object_name).repair(
        false,
        userId,
        "cloud",
        "scheduled",
      );
    } catch (error) {
      console.warn(
        structuredLog("warn", "library.scheduled_check_failed", {
          userId,
          ...diagnosticError(error),
        }),
      );
    }
  }
}

/** Expires credentials, export links and stale uploads, runs the daily backup, and checks libraries weekly. */
export async function runScheduledMaintenance(
  controller: ScheduledController,
  env: Env,
): Promise<void> {
  const now = Date.now();
  await batch(env.ACCOUNTS, [
    deleteExpiredSessions.bindParams({ now }),
    deleteExpiredAuthChallenges.bindParams({ now }),
    deleteExpiredOauthRequests.bindParams({ now }),
    deleteExpiredOauthCodes.bindParams({ now }),
    deleteExpiredOauthAccessTokens.bindParams({ now }),
    deleteExpiredOauthRefreshTokens.bindParams({ now }),
    deleteExpiredArchiveLinks.bindParams({ now }),
    forgetExpiredGrants.bindParams(),
    forgetUnusedClientMetadataQuery.bindParams({ cutoff: unusedClientMetadataCutoff(now) }),
  ]);
  await cleanupStaleUploads(env);
  if (controller.cron === BACKUP_SCHEDULE) {
    await runScheduledBackups(env, controller.scheduledTime);
  }
  if (controller.cron === WEEKLY_CHECK_SCHEDULE) {
    await runScheduledLibraryChecks(env);
  }
}
