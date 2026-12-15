// Runs the project's `cf` with the caller's credentials: CLOUDFLARE_API_TOKEN in CI, or the
// profile that `cf auth login` signed in to.

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

/** The repository root. */
export const ROOT = resolve(import.meta.dirname, "../..");

const cfBin = join(dirname(createRequire(import.meta.url).resolve("cf/package.json")), "bin", "cf");

interface CfOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Stream output instead of parsing it as JSON. */
  inherit?: boolean;
}

/** Run `cf` and parse its JSON output. Output is not echoed, so names stay out of CI logs. */
export function cf(args: string[], options: CfOptions = {}): unknown {
  const result = spawnSync(process.execPath, [cfBin, ...args], {
    cwd: options.cwd ?? ROOT,
    encoding: "utf8",
    env: { ...process.env, ...options.env, CF_SEND_TELEMETRY: "false" },
    stdio: options.inherit ? "inherit" : "pipe",
  });
  if (result.status !== 0) {
    throw new Error(`cf ${args.slice(0, 3).join(" ")} failed:\n${result.stderr ?? ""}`);
  }
  const text = options.inherit ? "" : result.stdout.trim();
  return text ? JSON.parse(text) : undefined;
}

/** Cloudflare list responses arrive as a bare array or wrapped in `result` / a named field. */
export function items(value: unknown, field?: string): Record<string, unknown>[] {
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

/** Loads `deploy/.env`, where a deployment from a computer keeps its settings and secrets. */
export function loadLocalEnv(): void {
  try {
    process.loadEnvFile(join(ROOT, "deploy/.env"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}
