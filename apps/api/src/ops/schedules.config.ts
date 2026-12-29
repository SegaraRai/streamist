/** When the daily backup runs in UTC. `SCHEDULES.backup` and `nextBackupAt` both read this. */
export const BACKUP_TIME_UTC = {
  hour: 3,
  minute: 15,
} as const;

/**
 * How close to the daily backup no other one can be started, so that the two never overlap: a run
 * takes at most 15 minutes, and Cloudflare may start the daily one a little late.
 */
export const BACKUP_QUIET_MINUTES = {
  before: 15,
  after: 5,
} as const;

/**
 * Cron schedules for the API Worker. Both `apps/api/cloudflare.config.ts` and
 * `apps/api/src/ops/scheduled.ts` read from here so triggers and handlers stay in sync.
 */
export const SCHEDULES = {
  /** Hourly credential/upload cleanup. */
  maintenance: "15 * * * *",
  /** Daily backup of accounts D1 and every user library. */
  backup: `${BACKUP_TIME_UTC.minute} ${BACKUP_TIME_UTC.hour} * * *`,
  /** Weekly dry-run library integrity check on Sunday at 03:30 UTC. */
  weeklyCheck: "30 3 * * SUN",
} as const;
