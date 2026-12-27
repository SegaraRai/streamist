import {
  POLICY_CONFLICT,
  type LibraryPolicy,
  type LibraryPolicyUpdateRequest,
} from "@streamist/core/guidance";

import type { LibraryDurableObject } from "./durable-object.ts";
import getPolicy from "./queries/policy/get-policy.sql";
import upsertPolicy from "./queries/policy/upsert-policy.sql";
import { fail, ok, type LibraryResult } from "./result.ts";

export function readPolicy(lib: LibraryDurableObject): LibraryPolicy {
  const row = getPolicy.runSync(lib.sql);
  return row
    ? {
        text: row.text,
        version: row.version,
        updatedAt: new Date(row.updated_at).toISOString(),
      }
    : {
        text: "",
        version: 0,
        updatedAt: null,
      };
}

/**
 * Saves the policy unless it changed since `baseVersion`. The library revision stays the same, so
 * that writing down a policy does not turn the edits of an agent at work into conflicts.
 */
export function writePolicy(
  lib: LibraryDurableObject,
  { text, baseVersion }: LibraryPolicyUpdateRequest,
): LibraryResult<LibraryPolicy> {
  const { version } = readPolicy(lib);
  if (version !== baseVersion) {
    return {
      ...fail(409, "The library policy was changed elsewhere"),
      code: POLICY_CONFLICT,
    };
  }
  upsertPolicy.runSync(lib.sql, {
    text,
    version: version + 1,
    updatedAt: Date.now(),
  });
  return ok(readPolicy(lib));
}
