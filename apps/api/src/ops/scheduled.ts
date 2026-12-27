import { batch } from "reylo";

import forgetUnusedClientMetadata from "../accounts-db/auth/forget-unused-client-metadata.sql";
import deleteExpiredArchiveLinks from "../accounts-db/ops/delete-expired-archive-links.sql";
import deleteExpiredAuthChallenges from "../accounts-db/ops/delete-expired-auth-challenges.sql";
import deleteExpiredInvitations from "../accounts-db/ops/delete-expired-invitations.sql";
import deleteExpiredOauthAccessTokens from "../accounts-db/ops/delete-expired-oauth-access-tokens.sql";
import deleteExpiredOauthAuthorizations from "../accounts-db/ops/delete-expired-oauth-authorizations.sql";
import deleteExpiredOauthRefreshTokens from "../accounts-db/ops/delete-expired-oauth-refresh-tokens.sql";
import deleteExpiredSessions from "../accounts-db/ops/delete-expired-sessions.sql";
import forgetExpiredGrants from "../accounts-db/ops/forget-expired-grants.sql";
import listBackupUsers from "../accounts-db/ops/list-backup-users.sql";
import { unusedClientMetadataCutoff } from "../auth/client-metadata.ts";
import type { Env } from "../env.ts";
import { cleanupStaleUploads } from "../uploads/uploads.ts";
import { runScheduledBackups } from "./backups.ts";
import { diagnosticError } from "./diagnostics.ts";
import { structuredLog } from "./observability.ts";
import { SCHEDULES } from "./schedules.config.ts";

async function runScheduledLibraryChecks(env: Env): Promise<void> {
  const users = await listBackupUsers.run(env.ACCOUNTS);
  for (const user of users) {
    const userId = user.id;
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

async function forgetExpired(env: Env): Promise<void> {
  const now = Date.now();
  await batch(env.ACCOUNTS, [
    deleteExpiredSessions.bindParams({ now }),
    deleteExpiredAuthChallenges.bindParams({ now }),
    deleteExpiredInvitations.bindParams({ now }),
    deleteExpiredOauthAuthorizations.bindParams({ now }),
    deleteExpiredOauthAccessTokens.bindParams({ now }),
    deleteExpiredOauthRefreshTokens.bindParams({ now }),
    deleteExpiredArchiveLinks.bindParams({ now }),
    forgetExpiredGrants.bindParams(),
    forgetUnusedClientMetadata.bindParams({
      cutoff: unusedClientMetadataCutoff(now),
    }),
  ]);
}

/**
 * Runs scheduled maintenance: expires credentials, archive links, and stale uploads; executes daily
 * backups; and runs weekly library checks. Each task runs independently so a cleanup failure does
 * not prevent backups.
 */
export async function runScheduledMaintenance(
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  env: Env,
): Promise<void> {
  const tasks: [operation: string, run: () => Promise<unknown>][] = [
    ["forget_expired", () => forgetExpired(env)],
    ["clean_up_uploads", () => cleanupStaleUploads(env)],
  ];
  if (controller.cron === SCHEDULES.backup) {
    tasks.push(["backup", () => runScheduledBackups(env, controller.scheduledTime)]);
  }
  if (controller.cron === SCHEDULES.weeklyCheck) {
    tasks.push(["check_libraries", () => runScheduledLibraryChecks(env)]);
  }
  const errors: unknown[] = [];
  for (const [operation, run] of tasks) {
    try {
      await run();
    } catch (error) {
      errors.push(error);
      console.error(
        structuredLog("error", "scheduled.failed", {
          operation,
          ...diagnosticError(error),
        }),
      );
    }
  }
  if (errors.length > 0) {
    // The run still counts as failed.
    throw errors.length === 1 ? errors[0] : new AggregateError(errors, "Scheduled tasks failed");
  }
}
