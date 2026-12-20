import {
  COMPATIBILITY_DATE,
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
import { RATE_LIMITS } from "./src/ops/rate-limits.config.ts";

/** Paths on the public hostname that reach this Worker; everything else goes to the web Worker. */
const API_PATHS = [
  "/api/*",
  "/media/*",
  "/oauth/authorize*",
  "/oauth/token*",
  "/oauth/revoke*",
  "/oauth/request/*",
  "/mcp",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server*",
  "/healthz*",
  "/internal/*",
];

export function apiWorker() {
  const site = instance();
  const names = resourceNames(site.prefix);
  const namespaces = rateLimitNamespaces(site.prefix);
  const rateLimit = (name: keyof typeof namespaces) =>
    bindings.rateLimit({
      namespace: namespaces[name],
      simple: {
        limit: RATE_LIMITS[name],
        period: 60,
      },
    });
  const deployed = site.hostname !== undefined;
  const origin = deployed ? `https://${site.hostname}` : "http://localhost:5173";
  const transcoderImage = process.env.STREAMIST_TRANSCODER_IMAGE?.trim();
  // A declared secret must be supplied on the first deploy, so this optional one is declared only
  // when the deployment provides it. Once set, it stays on the Worker.
  const migrationImport = process.env.STREAMIST_MIGRATION_IMPORT_TOKEN?.trim()
    ? { MIGRATION_IMPORT_TOKEN: bindings.secret() }
    : {};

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
      ? API_PATHS.map((path) => triggers.fetch({ pattern: `${site.hostname}${path}` }))
      : []),
    triggers.scheduled({ schedule: "15 * * * *" }),
    // The daily backup is the one at 03:15; `BACKUP_SCHEDULE` in ops/backups.ts must match.
    triggers.scheduled({ schedule: "15 3 * * *" }),
    // Weekly dry-run library check at Sunday 03:30 UTC; `WEEKLY_CHECK_SCHEDULE` in ops/scheduled.ts must match.
    triggers.scheduled({ schedule: "30 3 * * SUN" }),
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
      compatibilityFlags: ["nodejs_compat"],
      entrypoint,
      workersDev: !deployed,
      triggers: workerTriggers,
      observability: {
        enabled: true,
        logs: {
          enabled: true,
          invocationLogs: true,
        },
        traces: {
          enabled: true,
          headSamplingRate: 0.1,
        },
      },
      exports: {
        LibraryDurableObject: exports.durableObject({ storage: "sqlite" }),
        PlaybackDurableObject: exports.durableObject({ storage: "sqlite" }),
        LibraryQuerySandbox: exports.durableObject({ storage: "sqlite" }),
        Transcoder: exports.durableObject({ storage: "sqlite" }),
        TranscoderContainer: exports.durableObject({ storage: "sqlite", container: transcoder }),
        TransformWorkflow: exports.workflow({ name: names.transformWorkflow }),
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
        STAGE: bindings.text(deployed ? "production" : "local"),
        RELEASE_ID: bindings.text(process.env.STREAMIST_API_RELEASE_ID?.trim() || "local"),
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
