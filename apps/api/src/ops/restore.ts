import { BACKUP_PREFIX } from "@streamist/deploy/instance";
import { Hono, type Context } from "hono";
import { z } from "zod";

import findUserByUsername from "../accounts-db/ops/find-user-by-username.sql";
import switchLibrary from "../accounts-db/ops/switch-library.sql";
import { libraryName } from "../auth/accounts.ts";
import { defineAppHandler, type AppEnv } from "../auth/principal.ts";
import type { Env } from "../env.ts";
import { resultResponse } from "../library/result.ts";
import { jsonError } from "../utils.ts";
import { diagnosticError } from "./diagnostics.ts";
import { requireSecret } from "./internal.ts";
import { structuredLog } from "./observability.ts";

const LoadRequestSchema = z.object({
  /** R2 object key of the library backup in the backups bucket. */
  backup: z.string().min(1).max(1024),
  /** Proceed even if the currently active library Durable Object is unreachable. */
  ignoreCurrent: z.boolean().default(false),
});

const ActivateRequestSchema = z.object({
  ignoreCurrent: z.boolean().default(false),
});

/**
 * Operator routes for restoring library backups (see deploy/RESTORE.md).
 * Exposed only when `RESTORE_TOKEN` is configured.
 */
export const restore = new Hono<AppEnv>();

restore.use("*", requireSecret("RESTORE_TOKEN"));

const backupsOf = (env: Env, userId: string) =>
  `${BACKUP_PREFIX}${env.STAGE}/users/${userId}/library/`;

/** Validates that `name` is a restored library name (`<userId>:<label>`) for the account. */
const isRestoredName = (userId: string, name: string) =>
  name.startsWith(`${userId}:`) && /^[a-z0-9-]{1,40}$/u.test(name.slice(userId.length + 1));

/** Resolves the library Durable Object specified by path params if it belongs to the account. */
async function namedLibrary(context: Context<AppEnv>) {
  const userId = context.req.param("userId")!;
  const name = context.req.param("name")!;
  const current = await libraryName(context.env.ACCOUNTS, userId);
  if (current === null) {
    return jsonError("Unknown account", 404);
  }
  // An account's first library has the account's ID as its name.
  if (name !== current && name !== userId && !isRestoredName(userId, name)) {
    return jsonError("No library of this account has that name", 404);
  }
  const library = context.env.LIBRARIES.getByName(name);
  const { revision, state } = await library.restoreState();
  if (name !== current && !state) {
    return jsonError("No library of this account has that name", 404);
  }
  return {
    userId,
    name,
    current,
    library,
    revision,
    state,
  };
}

/** Awaits a library RPC call, returning null if the call fails. */
const answerOf = <T>(ask: () => Promise<T>): Promise<T | null> => ask().catch(() => null);

/**
 * Pauses background work on the active library and returns its revision (or 0 if unreachable
 * and `ignore` is true).
 */
async function holdCurrent(env: Env, name: string, ignore: boolean): Promise<number | Response> {
  try {
    return await env.LIBRARIES.getByName(name).hold();
  } catch (error) {
    console.error(structuredLog("error", "restore.hold_failed", diagnosticError(error)));
    return ignore
      ? 0
      : jsonError(
          "The library in use does not answer. Try again, or set ignoreCurrent if it is broken",
          503,
        );
  }
}

/** Lists an account's active library status and available backups (newest first). */
restore.get("/users/:username", async (context) => {
  const user = await findUserByUsername.run(context.env.ACCOUNTS, {
    username: context.req.param("username"),
  });
  const name = user ? await libraryName(context.env.ACCOUNTS, user.id) : null;
  if (!user || !name) {
    return jsonError("Unknown account", 404);
  }
  const backups: { key: string; byteSize: number; createdAt: string }[] = [];
  let cursor: string | undefined;
  do {
    const page: R2Objects = await context.env.BACKUPS.list({
      prefix: backupsOf(context.env, user.id),
      ...(cursor && { cursor }),
    });
    for (const { key, size, uploaded } of page.objects) {
      backups.push({ key, byteSize: size, createdAt: uploaded.toISOString() });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const library = await answerOf(async () => context.env.LIBRARIES.getByName(name).restoreState());
  return context.json({
    ok: true,
    data: {
      ...user,
      library: {
        name,
        answers: library !== null,
        revision: library?.revision ?? null,
        held: library?.state?.held ?? false,
      },
      backups: backups.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)),
    },
  });
});

/** Loads a backup into a new library Durable Object without switching the account's active library. */
restore.put(
  "/users/:userId/libraries/:name",
  defineAppHandler({ json: LoadRequestSchema })(async (context, { json }) => {
    const userId = context.req.param("userId")!;
    const name = context.req.param("name")!;
    const current = await libraryName(context.env.ACCOUNTS, userId);
    if (current === null) {
      return jsonError("Unknown account", 404);
    }
    if (name === current || !isRestoredName(userId, name)) {
      return jsonError(
        "Name the new library <userId>:<label>, with a label of a-z, 0-9 and hyphens",
        400,
      );
    }
    if (!json.backup.startsWith(backupsOf(context.env, userId))) {
      return jsonError("This is not a backup of the account's library", 400);
    }
    // Pause the active library so no media referenced by the backup is deleted during restore.
    const held = await holdCurrent(context.env, current, json.ignoreCurrent);
    if (held instanceof Response) {
      return held;
    }
    const result = await context.env.LIBRARIES.getByName(name).loadBackup(json.backup);
    console.info(
      structuredLog("info", "restore.loaded", {
        outcome: String(result.ok),
      }),
    );
    return resultResponse(result);
  }),
);

/** Inspects a library's usage and dry-run integrity check without modifying state. */
restore.get("/users/:userId/libraries/:name", async (context) => {
  const named = await namedLibrary(context);
  if (named instanceof Response) {
    return named;
  }
  const { userId, name, current, library, revision, state } = named;
  const status = { name, inUse: name === current, revision, ...state };
  if (state && !state.ready) {
    return context.json({ ok: true, data: status });
  }
  const usage = await library.usage();
  const check = await library.repair(false, userId);
  return context.json({
    ok: true,
    data: {
      ...status,
      usage: usage.data,
      check: check.data,
    },
  });
});

/**
 * Activates a restored (or previous) library for the account, or resumes background work if the
 * target library is already active. Safe to retry after a partial failure.
 */
restore.post(
  "/users/:userId/libraries/:name/activate",
  defineAppHandler({ json: ActivateRequestSchema })(async (context, { json }) => {
    const named = await namedLibrary(context);
    if (named instanceof Response) {
      return named;
    }
    const { userId, name, current, library, state } = named;
    if (state && !state.ready) {
      return jsonError("This library was not loaded completely", 409);
    }
    if (name === current) {
      await library.release();
      return context.json({ ok: true, data: { name, previous: null } });
    }
    const seen = await holdCurrent(context.env, current, json.ignoreCurrent);
    if (seen instanceof Response) {
      return seen;
    }
    // Advance revision before switching so clients never observe a lower revision number.
    const revision = await library.raiseRevision(seen);
    const switched = await switchLibrary.run(context.env.ACCOUNTS, {
      library: name,
      userId,
      current,
    });
    if (!switched) {
      return jsonError("The account changed its library meanwhile", 409);
    }
    await library.release();
    // Clients that miss this disconnect will switch on reconnect or page reload.
    await answerOf(async () => context.env.LIBRARIES.getByName(current).disconnectPages());
    console.info(structuredLog("info", "restore.activated"));
    return context.json({
      ok: true,
      data: {
        name,
        previous: current,
        revision,
      },
    });
  }),
);

/** Deletes an inactive library Durable Object while preserving its media objects in R2. */
restore.delete("/users/:userId/libraries/:name", async (context) => {
  const named = await namedLibrary(context);
  if (named instanceof Response) {
    return named;
  }
  if (named.name === named.current) {
    return jsonError("The account uses this library", 409);
  }
  await named.library.discard();
  return context.json({
    ok: true,
    data: {
      deleted: named.name,
    },
  });
});
