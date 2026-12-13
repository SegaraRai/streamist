// Create or reconcile the stateful resources that `cloudflare.config.ts` cannot describe, then
// apply D1 migrations. Safe to run before every deploy: it creates what is missing, replaces
// bucket settings with the declared ones, and never deletes anything.
//
// STREAMIST_HOSTNAME=streamist.example.com node deploy/setup.ts [--dry-run]

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import { instance, resourceNames } from "./instance.ts";

const ROOT = resolve(import.meta.dirname, "..");
const dryRun = process.argv.includes("--dry-run");
const site = instance();
if (!site.hostname) {
  throw new Error("Set STREAMIST_HOSTNAME to the instance's public hostname");
}
const names = resourceNames(site.prefix);
const location = site.location;

const cfBin = join(dirname(createRequire(import.meta.url).resolve("cf/package.json")), "bin", "cf");

/** Run `cf` and parse its JSON output. Output is not echoed, so names stay out of CI logs. */
function cf(args: string[]): unknown {
  const result = spawnSync(process.execPath, [cfBin, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, CF_SEND_TELEMETRY: "false" },
  });
  if (result.status !== 0) {
    throw new Error(`cf ${args.slice(0, 3).join(" ")} failed:\n${result.stderr}`);
  }
  const text = result.stdout.trim();
  return text ? JSON.parse(text) : undefined;
}

/** Cloudflare list responses arrive as a bare array or wrapped in `result` / a named field. */
function items(value: unknown, field?: string): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value as Record<string, unknown>[];
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of [field, "result", "items"].filter(Boolean) as string[]) {
      if (key in record) {
        return items(record[key], field);
      }
    }
  }
  return [];
}

function step(message: string, action: () => void) {
  console.info(`${dryRun ? "[dry-run] " : ""}${message}`);
  if (!dryRun) {
    action();
  }
}

// D1: the database is found by name and migrated by ID.
const databases = items(cf(["d1", "list", "--name", names.accounts]));
let database = databases.find((entry) => entry.name === names.accounts);
if (!database) {
  step("Create the Accounts D1 database", () => {
    database = cf([
      "d1",
      "create",
      "--name",
      names.accounts,
      "--primary-location-hint",
      location,
    ]) as Record<string, unknown>;
  });
}
const identifier = database?.uuid ?? database?.id;
const databaseId = typeof identifier === "string" ? identifier : "";
step("Apply D1 migrations", () => {
  if (!databaseId) {
    throw new Error("Could not determine the Accounts D1 database ID");
  }
  cf([
    "d1",
    "migrations",
    "apply",
    databaseId,
    "--dir",
    join(ROOT, "apps/api/migrations"),
    "--table",
    "d1_migrations",
  ]);
});

// R2: media is read and written directly by browsers through signed URLs.
const buckets = new Set(
  items(cf(["r2", "buckets", "list", "--name-contains", site.prefix]), "buckets").map((entry) =>
    String(entry.name),
  ),
);
for (const bucket of [names.media, names.backups]) {
  if (!buckets.has(bucket)) {
    step(`Create the ${bucket === names.media ? "media" : "backup"} R2 bucket`, () => {
      cf(["r2", "buckets", "create", "--name", bucket, "--location-hint", location]);
    });
  }
}
const abortIncompleteUploads = {
  id: "abort-incomplete-multipart-uploads",
  enabled: true,
  conditions: { prefix: "" },
  abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: 7 * 24 * 60 * 60 } },
};
for (const bucket of [names.media, names.backups]) {
  step("Set R2 lifecycle rules", () => {
    cf([
      "r2",
      "buckets",
      "lifecycle",
      "replace",
      bucket,
      "--rules",
      JSON.stringify([abortIncompleteUploads]),
      "--force",
    ]);
  });
}
step("Set media CORS rules", () => {
  cf([
    "r2",
    "buckets",
    "cors",
    "replace",
    names.media,
    "--rules",
    JSON.stringify([
      {
        id: "browser-media-access",
        allowed: {
          origins: [`https://${site.hostname}`],
          methods: ["GET", "HEAD", "PUT"],
          headers: ["cache-control", "content-type", "range", "x-amz-*"],
        },
        exposeHeaders: ["accept-ranges", "content-length", "content-range", "etag"],
        maxAgeSeconds: 7_200,
      },
    ]),
    "--force",
  ]);
});

// Queues: the consumer trigger in the API config refers to both by name.
const queues = new Set(
  items(cf(["queues", "list", "--per-page", "1000"])).map((entry) => String(entry.queue_name)),
);
for (const queue of [names.transformDeadLetterQueue, names.transformQueue]) {
  if (!queues.has(queue)) {
    step("Create a transform queue", () => {
      cf(["queues", "create", "--queue-name", queue]);
    });
  }
}

console.info("Setup complete");
