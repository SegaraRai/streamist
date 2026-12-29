// Deploys one Streamist instance: the GitHub Actions workflow and a deployment from a computer
// run the same steps. Settings and secrets come from the environment or `deploy/.env`
// (see deploy/README.md).
//
//   vp run @streamist/deploy#deploy    deploy, then print the owner setup link if there is no owner
//   vp run @streamist/deploy#deploy --no-setup-link
//                                      deploy only (CI: workflow logs may be public)
//   vp run @streamist/deploy#setup-link
//                                      print a new owner setup link without deploying

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { generateFingerprints } from "@streamist/tool-ci/fingerprints";
import { verifyWebRelease } from "@streamist/tool-ci/web-release";

import { cf, items, loadLocalEnv, ROOT } from "../cf.ts";
import { instance, resourceNames, TRANSCODER_IMAGE_REPOSITORY } from "../instance.ts";
import { copyImage, dockerHub, taggedDigest } from "../registry.ts";

loadLocalEnv();

const CLOUDFLARE_REGISTRY = "registry.cloudflare.com";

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
    env: {
      ...process.env,
      ...env,
    },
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
  await expectOk("/internal/deployment/readiness", {
    method: "POST",
    headers: {
      ...authorization,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      releaseId,
      state,
      message,
    }),
  });
}

/** Lets the API release process media once a transcoder Container starts. */
async function enableMediaProcessing(releaseId: string): Promise<void> {
  try {
    // Cloudflare may still be preparing the image, and the previous API release, which refuses the
    // readiness of another one, can answer for about a minute after a deployment.
    await retry(12, 10_000, async () => {
      await expectOk("/internal/transcoder/healthz", {
        headers: authorization,
      });
      await setReadiness(releaseId, "ready");
    });
  } catch (error) {
    await setReadiness(releaseId, "degraded", "The transcoder did not start").catch(
      () => undefined,
    );
    throw error;
  }
}

/** Waits until the web release answers, so that the checks after it do not test the previous one. */
async function waitForWebRelease(releaseId: string): Promise<void> {
  try {
    await retry(24, 5_000, async () => {
      const response = await expectOk("/.well-known/streamist-release");
      const active = ((await response.json()) as { releaseId?: string }).releaseId;
      if (active !== releaseId) {
        throw new Error(`the web release ${active ?? "unknown"} still answers`);
      }
    });
  } catch (error) {
    // Slow propagation is not a failed deployment.
    console.warn(
      `The new web release was not seen: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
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

/**
 * The image to start, in the account's own registry: a copy of the one published for these
 * transcoder sources, or undefined to build it from the Dockerfile.
 */
async function transcoderImage(hash: string): Promise<string | undefined> {
  const override = process.env.STREAMIST_TRANSCODER_IMAGE?.trim();
  if (override === "build" || override?.startsWith(`${CLOUDFLARE_REGISTRY}/`)) {
    return override === "build" ? undefined : override;
  }
  const [, sourceName, tag] =
    /^(?:docker\.io\/)?([^/:@]+\/[^/:@]+):([\w.-]+)$/u.exec(
      override ?? `${TRANSCODER_IMAGE_REPOSITORY}:${hash}`,
    ) ?? [];
  if (!sourceName || !tag) {
    throw new Error("STREAMIST_TRANSCODER_IMAGE must be `build` or a tagged Docker Hub image");
  }
  const account = required("CLOUDFLARE_ACCOUNT_ID");
  const credentials = cf([
    "containers",
    "registries",
    "credentials",
    "generate",
    CLOUDFLARE_REGISTRY,
    "--body",
    JSON.stringify({
      expiration_minutes: 15,
      permissions: ["pull", "push"],
    }),
  ]) as { username?: string; password?: string } | undefined;
  if (!credentials?.password) {
    throw new Error("Cloudflare returned no registry credentials");
  }
  const basic = `${credentials.username ?? "v1"}:${credentials.password}`;
  const target = {
    origin: `https://${CLOUDFLARE_REGISTRY}`,
    name: `${account}/${names.transcoderImage}`,
    authorization: `Basic ${Buffer.from(basic).toString("base64")}`,
  };
  // Content-addressed tags are immutable, so an image already in the target registry is reused.
  let digest = override ? null : await taggedDigest(target, tag);
  if (!digest) {
    const source = await dockerHub(sourceName);
    if (!(await taggedDigest(source, tag))) {
      if (override) {
        throw new Error(`${override} was not found on Docker Hub`);
      }
      return undefined;
    }
    console.info("Copying the transcoder image to the account's registry");
    digest = await copyImage(source, tag, target, tag);
  }
  return `${CLOUDFLARE_REGISTRY}/${target.name}@${digest}`;
}

/**
 * Prints cleanup instructions for the legacy transcoder application deployed before
 * `names.transcoder` existed. Deployments never delete resources automatically.
 */
function reportRetiredTranscoder(): void {
  const retired = items(cf(["containers", "applications", "list"])).find(
    (entry) => entry.name === names.retiredTranscoder,
  );
  if (typeof retired?.id === "string") {
    console.info(
      `The Container application ${names.retiredTranscoder} is no longer used. Once imports work, ` +
        `delete it with: vp exec cf containers applications delete ${retired.id}`,
    );
  }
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

  const r2AccountId = required("CLOUDFLARE_ACCOUNT_ID");
  const r2AccessKeyId = required("STREAMIST_R2_ACCESS_KEY_ID");
  const r2SecretAccessKey = required("STREAMIST_R2_SECRET_ACCESS_KEY");

  const api = join(ROOT, "apps/api");
  const web = join(ROOT, "apps/web");

  const apiRelease = hash("api");
  const transcoderRelease = hash("transcoder");
  const webRelease = hash("web");

  const image = await transcoderImage(transcoderRelease);
  console.info(
    image ? "Transcoder image: published" : "Transcoder image: built from the Dockerfile",
  );

  // Build and verify both Workers before touching any live resource, so the deploy phase only
  // uploads prebuilt artifacts and keeps the window between the API and web releases short.
  console.info("Preparing local schema databases for the API Worker");
  run(process.execPath, [join(api, "scripts/prepare-db.ts")], api);

  console.info("Building the API Worker");
  cf(["build"], {
    cwd: api,
    inherit: true,
    env: {
      STREAMIST_API_RELEASE_ID: apiRelease,
      STREAMIST_TRANSCODER_RELEASE_ID: transcoderRelease,
      STREAMIST_TRANSCODER_IMAGE: image ?? "",
    },
  });

  console.info("Building the web Worker");
  cf(["build"], {
    cwd: web,
    inherit: true,
    env: {
      STREAMIST_WEB_RELEASE_ID: webRelease,
    },
  });
  await verifyWebRelease(join(web, ".cloudflare/output/v1/workers/default"));

  run(process.execPath, [join(import.meta.dirname, "setup.ts")]);

  const secretsDirectory = mkdtempSync(join(tmpdir(), "streamist-deploy-"));
  const secretsFile = join(secretsDirectory, "api-secrets.json");
  try {
    writeFileSync(
      secretsFile,
      JSON.stringify({
        BOOTSTRAP_TOKEN: bootstrapToken,
        MIGRATION_IMPORT_TOKEN: process.env.STREAMIST_MIGRATION_IMPORT_TOKEN?.trim() || undefined,
        RESTORE_TOKEN: process.env.STREAMIST_RESTORE_TOKEN?.trim() || undefined,
        R2_ACCOUNT_ID: r2AccountId,
        R2_ACCESS_KEY_ID: r2AccessKeyId,
        R2_SECRET_ACCESS_KEY: r2SecretAccessKey,
      }),
      { mode: 0o600 },
    );
    console.info("Deploying the API Worker and the transcoder");
    cf(["deploy", "--prebuilt", "--secrets-file", secretsFile], {
      cwd: api,
      inherit: true,
    });
  } finally {
    rmSync(secretsDirectory, { recursive: true, force: true });
  }

  console.info("Deploying the web Worker");
  cf(["deploy", "--prebuilt"], {
    cwd: web,
    inherit: true,
  });

  console.info("Checking the transcoder");
  await enableMediaProcessing(apiRelease);

  // Only that the Workers answer. The build was verified before it was uploaded, and for a while
  // an edge can serve a page of the previous release whose assets are already gone.
  console.info("Checking the instance");
  await waitForWebRelease(webRelease);
  for (const path of ["/healthz", "/", "/register", "/oauth/consent?request=smoke-test"]) {
    await retry(8, 5_000, () => expectOk(path));
  }
  console.info(`Deployed ${origin}`);
  try {
    reportRetiredTranscoder();
  } catch {
    // Ignore reporting failures after deployment succeeds; the next deploy will retry.
  }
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
  throw new Error("Usage: vp run @streamist/deploy#deploy [--no-setup-link]");
}
