const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
const applicationName = process.env.CONTAINER_APPLICATION_NAME?.trim();
const timeoutMs = Number(process.env.CONTAINER_ROLLOUT_TIMEOUT_MS ?? 10 * 60 * 1000);
const pollMs = Number(process.env.CONTAINER_ROLLOUT_POLL_MS ?? 10_000);

if (!accountId || !apiToken || !applicationName) {
  throw new Error(
    "CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, and CONTAINER_APPLICATION_NAME are required",
  );
}

interface CloudflareResponse {
  success?: boolean;
  errors?: { code?: unknown }[];
  result?: unknown;
}

interface Application {
  id?: string;
  name?: string;
  state?: string;
  version?: unknown;
  active_rollout_id?: string;
  activeRolloutId?: string;
}

interface Rollout {
  status?: string;
  steps?: { status?: string }[];
}

const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/containers/applications`;
const headers = { authorization: `Bearer ${apiToken}` };

async function cloudflare<T>(path = ""): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, { headers });
  const body = (await response.json()) as CloudflareResponse;
  if (!response.ok || !body.success) {
    const codes = Array.isArray(body.errors)
      ? body.errors.map(({ code }) => String(code)).join(",")
      : "unknown";
    throw new Error(
      `Cloudflare Containers API failed (${String(response.status)}; codes=${codes})`,
    );
  }
  return body.result as T;
}

function applications(result: unknown): Application[] {
  if (Array.isArray(result)) {
    return result as Application[];
  }
  const items = (result as { items?: unknown } | null)?.items;
  if (Array.isArray(items)) {
    return items as Application[];
  }
  return [];
}

const listed = applications(await cloudflare<unknown>());
const application = listed.find(({ name }) => name === applicationName);
if (!application?.id) {
  throw new Error(`Container application not found: ${applicationName}`);
}

const deadline = Date.now() + timeoutMs;
let lastSummary = "";
let observedRolloutId: string | undefined;
const completedStatuses = new Set(["completed", "complete", "ready", "successful", "success"]);
const failedStatuses = new Set(["cancelled", "canceled", "failed", "replaced", "rolled_back"]);

while (Date.now() < deadline) {
  const current = await cloudflare<Application>(`/${encodeURIComponent(application.id)}`);
  const rolloutId = current.active_rollout_id ?? current.activeRolloutId;
  const applicationState = (current.state ?? "unknown").toLowerCase();

  if (!rolloutId) {
    if (observedRolloutId) {
      const completedRollout = await cloudflare<Rollout>(
        `/${encodeURIComponent(application.id)}/rollouts/${encodeURIComponent(observedRolloutId)}`,
      );
      const completedStatus = (completedRollout.status ?? "unknown").toLowerCase();
      if (completedStatuses.has(completedStatus)) {
        console.info(`Container rollout completed for ${applicationName}`);
        process.exit(0);
      }
      if (failedStatuses.has(completedStatus)) {
        throw new Error(`Container rollout did not complete (status=${completedStatus})`);
      }
    }
    if (["ready", "running"].includes(applicationState)) {
      console.info(`Container application ${applicationName} is ${applicationState}`);
      process.exit(0);
    }
    if (Number.isInteger(current.version)) {
      console.info(
        `Container application ${applicationName} has current version ${String(current.version)} and no active rollout`,
      );
      process.exit(0);
    }
    throw new Error(`Container application has no observable rollout (state=${applicationState})`);
  }
  observedRolloutId = rolloutId;

  const rollout = await cloudflare<Rollout>(
    `/${encodeURIComponent(application.id)}/rollouts/${encodeURIComponent(rolloutId)}`,
  );
  const status = (rollout.status ?? "unknown").toLowerCase();
  const steps = Array.isArray(rollout.steps) ? rollout.steps : [];
  const unhealthySteps = steps.filter((step) => {
    const stepStatus = (step.status ?? "").toLowerCase();
    return stepStatus && !["completed", "complete", "healthy", "pending"].includes(stepStatus);
  });
  const summary = `rollout=${rolloutId} status=${status} app=${applicationState} unhealthySteps=${String(unhealthySteps.length)}`;
  if (summary !== lastSummary) {
    console.info(summary);
    lastSummary = summary;
  }

  if (completedStatuses.has(status)) {
    console.info(`Container rollout completed for ${applicationName}`);
    process.exit(0);
  }
  if (failedStatuses.has(status)) {
    throw new Error(`Container rollout did not complete (${summary})`);
  }
  await new Promise((resolve) => setTimeout(resolve, pollMs));
}

throw new Error(`Timed out waiting for the Container rollout for ${applicationName}`);
