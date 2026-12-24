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
  /** The key of a library backup in the backups bucket. */
  backup: z.string().min(1).max(1024),
  /** Goes on although the library in use does not answer. */
  ignoreCurrent: z.boolean().default(false),
});

const ActivateRequestSchema = z.object({
  ignoreCurrent: z.boolean().default(false),
});

/**
 * Restores library backups, for whoever operates the instance; see deploy/RESTORE.md. The routes
 * exist only while the deployment sets a restore token.
 */
export const restore = new Hono<AppEnv>();

restore.use("*", requireSecret("RESTORE_TOKEN"));

const backupsOf = (env: Env, userId: string) =>
  `${BACKUP_PREFIX}${env.STAGE}/users/${userId}/library/`;

/** Names a library made by a restore, after the account it belongs to. */
const isRestoredName = (userId: string, name: string) =>
  name.startsWith(`${userId}:`) && /^[a-z0-9-]{1,40}$/u.test(name.slice(userId.length + 1));

/** The library a path names, if it is one the account has or had. */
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

/** What a library answers, or null when it cannot. */
const answerOf = <T>(ask: () => Promise<T>): Promise<T | null> => ask().catch(() => null);

/**
 * Stops the background work of the library in use, and answers with its revision: 0 when it does
 * not answer and `ignore` allows that.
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

/** An account, the library it uses and the backups there are of it, the newest first. */
restore.get("/users/:username", async (context) => {
  const user = await findUserByUsername.run(context.env.ACCOUNTS, {
    username: context.req.param("username"),
  });
  const name = user?.id ? await libraryName(context.env.ACCOUNTS, user.id) : null;
  if (!user?.id || !name) {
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

/** Loads a backup into a new library. The account goes on with the one it has. */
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
    // From here on nothing that the backup may name disappears from the media bucket.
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

/** What a library holds, and what a check of it finds. Changes nothing. */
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
 * Makes a library the one the account uses: one just restored, or the one it had before. For the
 * library in use, only lets its background work go on. Safe to repeat after a failure.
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
    // Before the switch, so that no device ever sees the lower revision.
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
    // A page that misses this follows when it connects again or is reloaded.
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

/** Deletes a library the account does not use. Its media stays in the bucket. */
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
