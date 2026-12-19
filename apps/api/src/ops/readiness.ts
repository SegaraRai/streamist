import findDeploymentReadiness from "../accounts-db/ops/find-deployment-readiness.sql";
import type { Env } from "../env.ts";

export const MEDIA_TRANSFORM_CAPABILITY = "mediaTransform" as const;

const READINESS_CACHE_MILLIS = 10_000;

interface ReadinessRow {
  state: "deploying" | "ready" | "degraded";
  target_release_id: string;
  ready_release_id: string | null;
  message: string | null;
  started_at: number;
  ready_at: number | null;
  updated_at: number;
}

export function releaseReadiness(
  row: Pick<ReadinessRow, "state" | "target_release_id" | "ready_release_id"> | null,
  releaseId: string,
): {
  available: boolean;
  state: "deploying" | "ready" | "degraded";
} {
  const available = row?.state === "ready" && row.ready_release_id === releaseId;
  return {
    available,
    state: available ? "ready" : row?.target_release_id === releaseId ? row.state : "deploying",
  };
}

export interface CapabilityReadiness {
  capability: typeof MEDIA_TRANSFORM_CAPABILITY;
  available: boolean;
  state: "deploying" | "ready" | "degraded";
  releaseId: string;
  message: string | null;
  startedAt: string | null;
  readyAt: string | null;
  updatedAt: string | null;
}

let readinessCache:
  | {
      releaseId: string;
      expiresAt: number;
      value: Promise<CapabilityReadiness>;
    }
  | undefined;

export async function mediaTransformReadiness(env: Env): Promise<CapabilityReadiness> {
  const releaseId = env.RELEASE_ID?.trim() || "unknown";
  if (env.STAGE === "local") {
    return {
      capability: MEDIA_TRANSFORM_CAPABILITY,
      available: true,
      state: "ready",
      releaseId,
      message: null,
      startedAt: null,
      readyAt: null,
      updatedAt: null,
    };
  }
  const now = Date.now();
  if (readinessCache?.releaseId === releaseId && readinessCache.expiresAt > now) {
    return readinessCache.value;
  }
  const value = loadMediaTransformReadiness(env, releaseId);
  readinessCache = {
    releaseId,
    expiresAt: now + READINESS_CACHE_MILLIS,
    value,
  };
  return value;
}

async function loadMediaTransformReadiness(
  env: Env,
  releaseId: string,
): Promise<CapabilityReadiness> {
  const row = await findDeploymentReadiness.run(env.ACCOUNTS, {
    capability: MEDIA_TRANSFORM_CAPABILITY,
  });
  const readinessRow = row
    ? {
        ...row,
        state: row.state as ReadinessRow["state"],
      }
    : null;
  const { available, state } = releaseReadiness(readinessRow, releaseId);
  const rowMatchesRelease = readinessRow?.target_release_id === releaseId;
  return {
    capability: MEDIA_TRANSFORM_CAPABILITY,
    available,
    state,
    releaseId,
    message: available
      ? null
      : rowMatchesRelease
        ? (readinessRow.message ?? "Media processing is being deployed")
        : "Media processing is being deployed",
    startedAt: rowMatchesRelease ? new Date(readinessRow.started_at).toISOString() : null,
    readyAt:
      rowMatchesRelease && readinessRow.ready_at
        ? new Date(readinessRow.ready_at).toISOString()
        : null,
    updatedAt: rowMatchesRelease ? new Date(readinessRow.updated_at).toISOString() : null,
  };
}

export async function requireMediaTransform(env: Env): Promise<Response | null> {
  const readiness = await mediaTransformReadiness(env);
  if (readiness.available) {
    return null;
  }
  return Response.json(
    {
      ok: false,
      error: {
        code: "service_not_ready",
        message: readiness.message,
      },
    },
    {
      status: 503,
      headers: {
        "retry-after": "30",
      },
    },
  );
}
