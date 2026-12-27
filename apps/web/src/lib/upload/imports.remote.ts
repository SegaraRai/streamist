import { query } from "$app/server";
import { ListJobsResponseSchema, SystemReadinessResponseSchema } from "@streamist/core/api";

import { pageApi } from "#lib/server/page-api.ts";

/**
 * Fetches recent import jobs and media-conversion readiness during SSR using the page's
 * credentials. Returns null on failure (e.g. in fixtures), letting the client fetch on mount.
 */
export const getImportOverview = query(async () => {
  const read = pageApi();
  if (!read) {
    return null;
  }
  try {
    const [jobs, readiness] = await Promise.all([
      read("/library/jobs?limit=30"),
      read("/system/readiness"),
    ]);
    const jobPage = ListJobsResponseSchema.parse(jobs);
    const ready = SystemReadinessResponseSchema.parse(readiness);
    if (!jobPage.ok || !ready.ok) {
      return null;
    }
    return {
      jobs: jobPage.data,
      mediaTransform: {
        available: ready.data.capabilities.mediaTransform.available,
        message: ready.data.capabilities.mediaTransform.message,
      },
    };
  } catch {
    return null;
  }
});
