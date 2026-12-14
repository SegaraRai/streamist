// Deploys one Streamist instance: the GitHub Actions workflow and a deployment from a computer
// run the same steps. Settings and secrets come from the environment or `deploy/.env`
// (see deploy/README.md).
//
//   node deploy/deploy.ts              deploy, then print the owner setup link if there is no owner
//   node deploy/deploy.ts --no-setup-link
//                                      deploy only (CI: workflow logs may be public)
//   node deploy/deploy.ts setup-link   print a new owner setup link without deploying

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { generateFingerprints } from "../tools/ci/src/fingerprints.ts";
import { cf, items, loadLocalEnv, ROOT } from "./cf.ts";
import { instance, resourceNames, TRANSCODER_IMAGE_REPOSITORY } from "./instance.ts";

loadLocalEnv();

const site = instance();
if (!site.hostname) {
  throw new Error("Set STREAMIST_HOSTNAME to the instance's public hostname");
}

const origin = `https://${site.hostname}`;
const names = resourceNames(site.prefix);

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Set ${name} (see deploy/README.md)`);
  }
  return value;
}

const bootstrapToken = required("STREAMIST_BOOTSTRAP_TOKEN");

function run(command: string, args: string[], cwd = ROOT, env: Record<string, string> = {}): void {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed`);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function retry<T>(attempts: number, delayMs: number, action: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      if (attempt >= attempts) {
        throw error;
      }
      await sleep(delayMs);
    }
  }
}

async function expectOk(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`${origin}${path}`, init);
  if (!response.ok) {
    throw new Error(`${init.method ?? "GET"} ${path} returned ${String(response.status)}`);
  }
  return response;
}

const authorization = { authorization: `Bearer ${bootstrapToken}` };

async function setReadiness(releaseId: string, state: "ready" | "degraded", message?: string) {
  await retry(3, 5_000, () =>
    expectOk("/internal/deployment/readiness", {
      method: "POST",
      headers: { ...authorization, "content-type": "application/json" },
      body: JSON.stringify({ releaseId, state, message }),
    }),
  );
}

/** Issues a single-use link that registers the owner, or returns null if one exists. */
async function setupLink(): Promise<string | null> {
  const response = await fetch(`${origin}/internal/setup-link`, {
    method: "POST",
    headers: authorization,
  });
  if (response.status === 409) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Could not issue a setup link (${String(response.status)})`);
  }
  return ((await response.json()) as { url: string }).url;
}

/** The published image for these transcoder sources, or undefined to build from the Dockerfile. */
async function transcoderImage(hash: string): Promise<string | undefined> {
  const override = process.env.STREAMIST_TRANSCODER_IMAGE?.trim();
  if (override) {
    return override === "build" ? undefined : override;
  }
  const [namespace, repository] = TRANSCODER_IMAGE_REPOSITORY.split("/");
  const response = await fetch(
    `https://hub.docker.com/v2/namespaces/${namespace}/repositories/${repository}/tags/${hash}`,
  ).catch(() => null);
  return response?.ok ? `docker.io/${TRANSCODER_IMAGE_REPOSITORY}:${hash}` : undefined;
}

/** Waits until the transcoder application has no rollout in progress. */
async function waitForRollout(): Promise<void> {
  const application = items(cf(["containers", "applications", "list"])).find(
    (entry) => entry.name === names.transcoder,
  );
  if (typeof application?.id !== "string") {
    throw new Error("The transcoder Container application was not found");
  }
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    const current = cf(["containers", "applications", "get", application.id]) as Record<
      string,
      unknown
    >;
    if (!current.active_rollout_id && !current.activeRolloutId) {
      return;
    }
    await sleep(10_000);
  }
  throw new Error("Timed out waiting for the transcoder rollout");
}

async function deploy(): Promise<void> {
  const fingerprints = await generateFingerprints(ROOT);
  const hash = (group: string) => {
    const value = fingerprints.groups[group]?.hash;
    if (!value) {
      throw new Error(`Missing fingerprint group ${group}`);
    }
    return value;
  };
  const apiRelease = hash("api");
  const image = await transcoderImage(hash("transcoder"));
  console.info(
    image ? `Transcoder image: ${image}` : "Transcoder image: built from the Dockerfile",
  );

  run("vp", ["run", "@streamist/core#build"]);
  run(process.execPath, ["deploy/setup.ts"]);

  const secretsDirectory = mkdtempSync(join(tmpdir(), "streamist-deploy-"));
  const secretsFile = join(secretsDirectory, "api-secrets.json");
  try {
    writeFileSync(
      secretsFile,
      JSON.stringify({
        BOOTSTRAP_TOKEN: bootstrapToken,
        MIGRATION_IMPORT_TOKEN: process.env.STREAMIST_MIGRATION_IMPORT_TOKEN?.trim() || undefined,
        R2_ACCOUNT_ID: required("CLOUDFLARE_ACCOUNT_ID"),
        R2_ACCESS_KEY_ID: required("STREAMIST_R2_ACCESS_KEY_ID"),
        R2_SECRET_ACCESS_KEY: required("STREAMIST_R2_SECRET_ACCESS_KEY"),
      }),
      { mode: 0o600 },
    );
    console.info("Deploying the API Worker and the transcoder");
    cf(["deploy", "--secrets-file", secretsFile], {
      cwd: join(ROOT, "apps/api"),
      inherit: true,
      env: {
        STREAMIST_API_RELEASE_ID: apiRelease,
        STREAMIST_TRANSCODER_RELEASE_ID: hash("transcoder"),
        STREAMIST_TRANSCODER_IMAGE: image ?? "",
      },
    });
  } finally {
    rmSync(secretsDirectory, { recursive: true, force: true });
  }

  try {
    console.info("Waiting for the transcoder rollout");
    await waitForRollout();

    console.info("Deploying the web Worker");
    const web = join(ROOT, "apps/web");
    cf(["deploy"], { cwd: web, inherit: true, env: { STREAMIST_WEB_RELEASE_ID: hash("web") } });
    run(
      process.execPath,
      [join(ROOT, "tools/ci/src/verify-web-release.ts"), ".cloudflare/output/v1/workers/default"],
      web,
    );

    console.info("Checking the instance");
    for (const path of ["/healthz", "/", "/register", "/oauth/consent?request=smoke-test"]) {
      await retry(8, 5_000, () => expectOk(path));
    }
    // New assets can take a moment to reach every edge after the Worker version goes live.
    await retry(6, 10_000, async () =>
      run(process.execPath, [join(ROOT, "tools/ci/src/verify-web-release.ts"), `${origin}/`]),
    );
    await retry(6, 10_000, () =>
      expectOk("/internal/transcoder/healthz", { headers: authorization }),
    );

    await setReadiness(apiRelease, "ready");
  } catch (error) {
    await setReadiness(apiRelease, "degraded", "Container rollout or smoke test failed").catch(
      () => undefined,
    );
    throw error;
  }
  console.info(`Deployed ${origin}`);
}

const command = process.argv[2];
if (command === "setup-link") {
  const url = await setupLink();
  console.info(
    url ? `Owner setup link (single use, 24 hours): ${url}` : "The instance has an owner.",
  );
} else if (command === undefined || command === "--no-setup-link") {
  await deploy();
  if (command !== "--no-setup-link") {
    const url = await setupLink();
    if (url) {
      console.info(`Owner setup link (single use, 24 hours): ${url}`);
    }
  }
} else {
  throw new Error("Usage: node deploy/deploy.ts [setup-link | --no-setup-link]");
}
