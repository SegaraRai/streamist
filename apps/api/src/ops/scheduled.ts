import { batch } from "reylo";

import deleteExpiredArchiveLinks from "../accounts-db/ops/delete-expired-archive-links.sql";
import deleteExpiredAuthChallenges from "../accounts-db/ops/delete-expired-auth-challenges.sql";
import deleteExpiredOauthAccessTokens from "../accounts-db/ops/delete-expired-oauth-access-tokens.sql";
import deleteExpiredOauthCodes from "../accounts-db/ops/delete-expired-oauth-codes.sql";
import deleteExpiredOauthRefreshTokens from "../accounts-db/ops/delete-expired-oauth-refresh-tokens.sql";
import deleteExpiredOauthRequests from "../accounts-db/ops/delete-expired-oauth-requests.sql";
import deleteExpiredSessions from "../accounts-db/ops/delete-expired-sessions.sql";
import forgetExpiredGrants from "../accounts-db/ops/forget-expired-grants.sql";
import {
  forgetUnusedClientMetadataQuery,
  unusedClientMetadataCutoff,
} from "../auth/client-metadata.ts";
import type { Env } from "../env.ts";
import { cleanupStaleUploads } from "../uploads/uploads.ts";
import { BACKUP_SCHEDULE, runScheduledBackups } from "./backups.ts";

/** Expires credentials, export links and stale uploads, and runs the daily backup. */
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
}
