import { query } from "$app/server";
import { ListJobsResponseSchema, SystemReadinessResponseSchema } from "@streamist/core/api";

import { pageApi } from "#lib/server/page-api.ts";

/**
 * The recent imports and whether the server converts media, read with the page's own credentials
 * so that the first render of the import screen already shows them. Null where they cannot be
 * read, as with fixtures; the page then reads them itself.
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
