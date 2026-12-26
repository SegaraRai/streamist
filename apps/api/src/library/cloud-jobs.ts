import { TransformCommandSchema } from "@streamist/core/ingest";

import type { Env, TransformQueueMessage } from "../env.ts";
import { CLOUD_LEASE } from "../jobs/job-lease.ts";
import { sendTransforms } from "../jobs/queue-send.ts";
import type { LibraryDurableObject as Library } from "./durable-object.ts";
import { recomputeJob } from "./jobs.ts";
import assignCloudSlot from "./queries/jobs/assign-cloud-slot.sql";
import countCloudDispatches from "./queries/jobs/count-cloud-dispatches.sql";
import deleteCloudDispatch from "./queries/jobs/delete-cloud-dispatch.sql";
import deleteFinishedDispatches from "./queries/jobs/delete-finished-dispatches.sql";
import expireCloudReservation from "./queries/jobs/expire-cloud-reservation.sql";
import getCloudCheckTime from "./queries/jobs/get-cloud-check-time.sql";
import hasReadyCloudItem from "./queries/jobs/has-ready-cloud-item.sql";
import insertCloudDispatch from "./queries/jobs/insert-cloud-dispatch.sql";
import listCloudSlots from "./queries/jobs/list-cloud-slots.sql";
import listDueCloudChecks from "./queries/jobs/list-due-cloud-checks.sql";
import listReadyCloudCommands from "./queries/jobs/list-ready-cloud-commands.sql";
import markCloudChecked from "./queries/jobs/mark-cloud-checked.sql";
import recoverCloudItem from "./queries/jobs/recover-cloud-item.sql";
import releaseCloudSlot from "./queries/jobs/release-cloud-slot.sql";
import renewCloudLease from "./queries/jobs/renew-cloud-lease.sql";
import waitForCloudSlot from "./queries/jobs/wait-for-cloud-slot.sql";

const MINUTE = 60_000;
const MAX_RETRIES = 3;

function concurrency(env: Pick<Env, "TRANSCODER_CONCURRENCY">) {
  const n = Number(env.TRANSCODER_CONCURRENCY);
  return Number.isSafeInteger(n * 4) && Number.isInteger(n) && n > 0 ? n : 8;
}

// A pending item with a reservation is dispatched. Keep the public job status compatible.
// Null priority keeps local work out of the ready index. Read command JSON only for the chosen items.
export function cloudAlarm(lib: Library) {
  const row = getCloudCheckTime.runSync(lib.sql);
  if (row?.due != null) {
    return Math.max(Date.now() + 1000, row.due + MINUTE);
  }
  return hasReadyCloudItem.runSync(lib.sql) ? Date.now() + MINUTE : null;
}

function reserve(lib: Library): TransformQueueMessage[] {
  const now = Date.now();
  deleteFinishedDispatches.runSync(lib.sql);
  const active = countCloudDispatches.runSync(lib.sql);
  const limit = concurrency(lib.env) * 4 - (active?.total ?? 0);
  if (limit <= 0) {
    return [];
  }
  const take = (repair: boolean, count: number) =>
    listReadyCloudCommands.runSync(lib.sql, {
      priority: Number(repair),
      count,
    });
  const first = active?.repairs ? [] : take(true, 1);
  const imports = take(false, limit - first.length);
  const remaining = limit - imports.length;
  const repairs = remaining > first.length ? take(true, remaining) : first;
  return [...repairs, ...imports].map((row) => {
    const command = TransformCommandSchema.parse(JSON.parse(row.command));
    const dispatchToken = crypto.randomUUID();
    insertCloudDispatch.runSync(lib.sql, {
      itemId: command.itemId,
      token: dispatchToken,
      expiresAt: now + 5 * MINUTE,
      now,
    });
    return {
      ...command,
      dispatchToken,
      dispatchExpiresAt: now + 5 * MINUTE,
    };
  });
}

export async function dispatchCloud(lib: Library) {
  const commands = lib.ctx.storage.transactionSync(() => reserve(lib));
  if (!commands.length) {
    return;
  }
  // Arm recovery before the first network call, including ambiguous send failures.
  await lib.scheduleMaintenance();
  await sendTransforms(lib.env, commands);
}

export function takeSlot(lib: Library, itemId: string, owner: string, fence: number) {
  const now = Date.now();
  const renewed = renewCloudLease.runSync(lib.sql, {
    expiresAt: now + CLOUD_LEASE,
    itemId,
    owner,
    fence,
  });
  if (!renewed) {
    return -1;
  }
  waitForCloudSlot.runSync(lib.sql, { now, itemId });
  const rows = listCloudSlots.runSync(lib.sql);
  const current = rows.find((r) => r.item_id === itemId);
  if (!current) {
    return -1;
  }
  if (current.slot !== null) {
    return current.slot;
  }
  const used = new Set(rows.map((r) => r.slot));
  const free = Array.from(
    { length: Math.min(concurrency(lib.env), rows.length) },
    (_, i) => i,
  ).filter((i) => !used.has(i));
  const waiting = rows.filter((r) => r.slot === null && r.waiting_since !== null);
  const repair = waiting.find((r) => r.repair);
  const ordered = waiting.toSorted((a, b) => Number(a.repair) - Number(b.repair));
  if (repair && !rows.some((r) => r.repair && r.slot !== null)) {
    ordered.splice(ordered.indexOf(repair), 1);
    ordered.unshift(repair);
  }
  const slot = free[ordered.indexOf(current)];
  if (slot === undefined) {
    return null;
  }
  assignCloudSlot.runSync(lib.sql, {
    slot,
    itemId,
  });
  return slot;
}

export function releaseSlot(lib: Library, itemId: string, owner: string, fence: number) {
  releaseCloudSlot.runSync(lib.sql, {
    itemId,
    owner,
    fence,
  });
}

type Check = ReturnType<typeof listDueCloudChecks.runSync>[number];

async function stopped(lib: Library, owner: string, leaseExpiresAt: number | null, now: number) {
  try {
    const instance = await lib.env.TRANSFORM_WORKFLOW.get(owner.slice("workflow:".length));
    const { status } = await instance.status();
    if (["errored", "terminated", "complete"].includes(status)) {
      return true;
    }
    if (status === "unknown") {
      return (leaseExpiresAt ?? 0) <= now;
    }
    return false;
  } catch {
    return (leaseExpiresAt ?? 0) <= now;
  }
}

function recover(lib: Library, row: Check, now: number) {
  const exhausted = row.cloud_retries >= MAX_RETRIES;
  const status = exhausted ? "failed" : "pending";
  const error = exhausted
    ? JSON.stringify({
        code: "transform_failed",
        message: "Cloud transform stopped repeatedly",
        retryable: true,
      })
    : null;
  // The Workflow can finish, renew or be replaced while its status is being fetched.
  const update = recoverCloudItem.runSync(lib.sql, {
    status,
    now,
    updatedAtIso: new Date(now).toISOString(),
    errorJson: error ?? "null",
    itemId: row.item_id,
    leaseJson: JSON.stringify({
      owner: row.lease_owner,
      expiresAt: row.lease_expires_at,
    }),
    fence: row.attempt,
    token: row.token,
  });
  if (update) {
    deleteCloudDispatch.runSync(lib.sql, {
      itemId: row.item_id,
    });
    recomputeJob(lib, row.job_id);
  }
}

export async function checkCloud(lib: Library) {
  const now = Date.now();
  // Bound each alarm after an upgrade with a large backlog of legacy Workflows.
  const rows = listDueCloudChecks.runSync(lib.sql, {
    cutoff: now - MINUTE,
  });
  await Promise.all(
    rows.map(async (row) => {
      markCloudChecked.runSync(lib.sql, {
        now,
        itemId: row.item_id,
      });
      // A reservation can expire while a release is still deploying. Only a
      // Workflow that acquired a lease can spend the recovery budget.
      if (row.lease_owner === null) {
        if (row.expires_at <= now) {
          expireCloudReservation.runSync(lib.sql, {
            itemId: row.item_id,
            token: row.token,
          });
        }
        return;
      }
      if (await stopped(lib, row.lease_owner, row.lease_expires_at, now)) {
        lib.ctx.storage.transactionSync(() => recover(lib, row, now));
      }
    }),
  );
  await dispatchCloud(lib);
}
