import { API_ROUTE_PATTERNS } from "@streamist/core/api";
import {
  COMPATIBILITY_DATE,
  WORKER_OBSERVABILITY,
  instance,
  rateLimitNamespaces,
  resourceNames,
} from "@streamist/deploy/instance";
import type { WorkerConfig } from "cf/config";
import {
  bindings,
  defineConfig,
  defineContainer,
  defineWorker,
  exports,
  triggers,
} from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { RATE_LIMIT_PERIOD_SECONDS, RATE_LIMITS } from "./src/ops/rate-limits.config.ts";
import { SCHEDULES } from "./src/ops/schedules.config.ts";

export function apiWorker() {
  const site = instance();
  const names = resourceNames(site.prefix);
  const namespaces = rateLimitNamespaces(site.prefix);
  const rateLimit = (name: keyof typeof namespaces) =>
    bindings.rateLimit({
      namespace: namespaces[name],
      simple: {
        limit: RATE_LIMITS[name],
        period: RATE_LIMIT_PERIOD_SECONDS,
      },
    });
  const deployed = site.hostname !== undefined;
  const origin = deployed ? `https://${site.hostname}` : "http://localhost:8717";
  const transcoderImage = process.env.STREAMIST_TRANSCODER_IMAGE?.trim();
  // A declared secret must be supplied on the first deploy, so these optional ones are declared
  // only when the deployment provides them. Once set, they stay on the Worker.
  const migrationImport = process.env.STREAMIST_MIGRATION_IMPORT_TOKEN?.trim()
    ? { MIGRATION_IMPORT_TOKEN: bindings.secret() }
    : {};
  const restoreToken = process.env.STREAMIST_RESTORE_TOKEN?.trim();
  const restore = restoreToken ? { RESTORE_TOKEN: bindings.secret() } : {};

  const transcoder = defineContainer({
    name: names.transcoder,
    // The Durable Object starts, sizes and stops each Container (src/jobs/transcoder.ts).
    schedulingPolicy: "durable-object",
    images: {
      // The deploy script points this at its copy of the image this repository publishes for the
      // same transcoder sources, so deployments need no Docker; otherwise it is built here.
      transcoder: transcoderImage
        ? { reference: transcoderImage }
        : { dockerfile: "../../crates/transcoder/Dockerfile", buildContext: "../.." },
    },
    observability: {
      logs: {
        enabled: true,
      },
    },
  });

  // Annotated so the routes spread does not narrow the list to a tuple.
  const workerTriggers: WorkerConfig["triggers"] = [
    ...(deployed
      ? API_ROUTE_PATTERNS.map((path) => triggers.fetch({ pattern: `${site.hostname}${path}` }))
      : []),
    ...Object.values(SCHEDULES).map((schedule) => triggers.scheduled({ schedule })),
    triggers.queue({
      name: names.transformQueue,
      deadLetterQueue: names.transformDeadLetterQueue,
      maxBatchSize: 5,
      maxBatchTimeout: 5,
      maxConcurrency: 10,
      maxRetries: 5,
      retryDelay: 30,
    }),
  ];

  return {
    transcoder,
    worker: defineWorker({
      name: names.api,
      compatibilityDate: COMPATIBILITY_DATE,
      compatibilityFlags: ["nodejs_compat", "webcrypto_modern_algorithms"],
      entrypoint,
      workersDev: !deployed,
      // Restoring a large library may take longer than the default 30-second limit. Apply this
      // override only when restore is enabled, because the CPU limit also bounds runaway agent
      // queries in LibraryQuerySandbox.
      ...(restoreToken && { limits: { cpuMs: 300_000 } }),
      triggers: workerTriggers,
      observability: WORKER_OBSERVABILITY,
      exports: {
        LibraryDurableObject: exports.durableObject({ storage: "sqlite" }),
        PlaybackDurableObject: exports.durableObject({ storage: "sqlite" }),
        LibraryQuerySandbox: exports.durableObject({ storage: "sqlite" }),
        Transcoder: exports.durableObject({ storage: "sqlite" }),
        TranscoderContainer: exports.durableObject({ storage: "sqlite", container: transcoder }),
        TransformWorkflow: exports.workflow({ name: names.transformWorkflow }),
        BackupWorkflow: exports.workflow({ name: names.backupWorkflow }),
      },
      env: {
        ACCOUNTS: bindings.d1({ name: names.accounts }),
        MEDIA: bindings.r2({ name: names.media }),
        BACKUPS: bindings.r2({ name: names.backups }),
        LIBRARY_CACHE: bindings.kv(),
        LIBRARIES: bindings.durableObject({
          worker: names.api,
          exportName: "LibraryDurableObject",
        }),
        PLAYBACK: bindings.durableObject({
          worker: names.api,
          exportName: "PlaybackDurableObject",
        }),
        LIBRARY_QUERIES: bindings.durableObject({
          worker: names.api,
          exportName: "LibraryQuerySandbox",
        }),
        TRANSCODERS: bindings.durableObject({
          worker: names.api,
          exportName: "TranscoderContainer",
        }),
        TRANSFORM_QUEUE: bindings.queue({ name: names.transformQueue }),
        TRANSFORM_WORKFLOW: bindings.workflow({
          name: names.transformWorkflow,
          worker: names.api,
          exportName: "TransformWorkflow",
        }),
        BACKUP_WORKFLOW: bindings.workflow({
          name: names.backupWorkflow,
          worker: names.api,
          exportName: "BackupWorkflow",
        }),
        STAGE: bindings.text(deployed ? "production" : "local"),
        RELEASE_ID: bindings.text(process.env.STREAMIST_API_RELEASE_ID?.trim() || "local"),
        TRANSCODER_CONCURRENCY: bindings.text(
          process.env.STREAMIST_TRANSCODER_CONCURRENCY?.trim() || "8",
        ),
        TRANSCODER_RELEASE_ID: bindings.text(
          process.env.STREAMIST_TRANSCODER_RELEASE_ID?.trim() || "local",
        ),
        APP_ORIGIN: bindings.text(origin),
        RP_ID: bindings.text(site.hostname ?? "localhost"),
        R2_BUCKET_NAME: bindings.text(names.media),
        R2_ACCOUNT_ID: bindings.secret(),
        R2_ACCESS_KEY_ID: bindings.secret(),
        R2_SECRET_ACCESS_KEY: bindings.secret(),
        BOOTSTRAP_TOKEN: bindings.secret(),
        RATE_LIMIT_AUTH: rateLimit("auth"),
        RATE_LIMIT_PUBLIC: rateLimit("public"),
        RATE_LIMIT_INTERNAL: rateLimit("internal"),
        RATE_LIMIT_API: rateLimit("api"),
        RATE_LIMIT_AGENT: rateLimit("agent"),
        RATE_LIMIT_MEDIA: rateLimit("media"),
        ...migrationImport,
        ...restore,
      },
    }),
  };
}

export default defineConfig(() => {
  const { transcoder, worker } = apiWorker();
  return {
    worker,
    containers: [transcoder],
  };
});
