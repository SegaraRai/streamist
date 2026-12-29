// The settings that make one Streamist deployment distinct from another. Each comes from the
// environment, so a fork deploys its own instance without editing source files.

/**
 * Docker Hub repository where this repository publishes the transcoder image, tagged with the
 * transcoder's content hash. Deployments copy it to the account's own registry, the only one
 * Containers start from.
 */
export const TRANSCODER_IMAGE_REPOSITORY = "segarai/streamist-transcoder";

/** Shared by both Workers; update it only in a change of its own. */
export const COMPATIBILITY_DATE = "2026-12-17";

/** R2 key prefix for scheduled backups, shared by the backup runner and the bucket lifecycle rule. */
export const BACKUP_PREFIX = "backups/";

/** Observability settings shared by the API and web Workers. */
export const WORKER_OBSERVABILITY = {
  enabled: true,
  logs: {
    enabled: true,
    invocationLogs: true,
  },
  traces: {
    enabled: true,
    headSamplingRate: 0.1,
  },
};

export interface Instance {
  /** Public hostname that serves the web app and the API, such as `streamist.example.com`. */
  hostname: string | undefined;
  /** Prefix for every Cloudflare resource name, such as `streamist`. */
  prefix: string;
  /** Location hint for D1 and R2. */
  location: string;
}

const PREFIX = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/u;
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

function value(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

/**
 * Read the instance from `STREAMIST_*` variables. Without a hostname the Workers build for local
 * development and `workers.dev`; the setup script and deploy workflow require one.
 */
export function instance(): Instance {
  const hostname = value("STREAMIST_HOSTNAME")?.toLowerCase();
  const prefix = value("STREAMIST_PREFIX") ?? "streamist";
  if (hostname !== undefined && !HOSTNAME.test(hostname)) {
    throw new Error("STREAMIST_HOSTNAME must be a hostname such as streamist.example.com");
  }
  if (!PREFIX.test(prefix)) {
    throw new Error("STREAMIST_PREFIX must be lowercase letters, digits and hyphens");
  }
  return {
    hostname,
    prefix,
    location: value("STREAMIST_LOCATION") ?? "apac",
  };
}

/**
 * Rate-limiting namespace IDs for the instance. Because Cloudflare requires account-unique numeric
 * IDs, they are derived from the prefix so instances with different prefixes have separate counters.
 */
export function rateLimitNamespaces(prefix: string) {
  let hash = 0x811c9dc5;
  for (const char of prefix) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  }
  const base = 1_000_000 + (hash % 100_000) * 10;
  const id = (offset: number) => String(base + offset);
  return {
    auth: id(0),
    public: id(1),
    internal: id(2),
    api: id(3),
    agent: id(4),
    media: id(5),
  };
}

/** Physical names of the stateful resources, shared by the Worker config and the setup script. */
export function resourceNames(prefix: string) {
  return {
    accounts: `${prefix}-accounts`,
    media: `${prefix}-media`,
    backups: `${prefix}-backups`,
    transformQueue: `${prefix}-transform`,
    transformDeadLetterQueue: `${prefix}-transform-dlq`,
    transformWorkflow: `${prefix}-transform`,
    backupWorkflow: `${prefix}-backup`,
    transcoder: `${prefix}-transcoder-v2`,
    /** The repository of the transcoder image in the account's Cloudflare registry. */
    transcoderImage: `${prefix}-transcoder`,
    /** Legacy Cloudflare-scheduled transcoder application replaced by `transcoder`. */
    retiredTranscoder: `${prefix}-transcoder`,
    api: `${prefix}-api`,
    web: `${prefix}-web`,
  };
}
