import { canUpdate, checkForUpdate, installUpdate, type AvailableUpdate } from "#platform/client";

/** Interval between automatic update checks (apps may stay open for days). */
const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

/** Checks for and installs new app versions. The browser always runs the server's version. */
export class AppUpdate {
  /** Whether this platform supports checking for app updates. */
  supported = $state(false);
  available = $state.raw<AvailableUpdate | null>(null);
  checking = $state(false);
  /** Whether the last check confirmed no newer version is available. */
  upToDate = $state(false);
  /** Download progress percentage while an update is downloading. */
  progress = $state<number | null>(null);

  readonly #refreshServerVersion: () => Promise<void>;

  /**
   * `refreshServerVersion` reads the version of the server again, which decides whether to recommend
   * an update. It must not reject.
   */
  constructor(refreshServerVersion: () => Promise<void>) {
    this.#refreshServerVersion = refreshServerVersion;
  }

  async start(): Promise<void> {
    this.supported = await canUpdate();
    if (!this.supported) {
      return;
    }
    const check = () => {
      this.check().catch((error: unknown) => {
        // Ignore transient check failures (e.g. offline); the next scheduled or manual check will retry.
        console.warn("Could not look for updates", error);
      });
    };
    check();
    setInterval(check, CHECK_INTERVAL_MS);
  }

  async check(): Promise<void> {
    if (this.checking || this.progress !== null) {
      return;
    }
    this.checking = true;
    try {
      const [available] = await Promise.all([checkForUpdate(), this.#refreshServerVersion()]);
      this.available = available;
      this.upToDate = this.available === null;
    } finally {
      this.checking = false;
    }
  }

  /** Installs the update and restarts the app. Returns only if the app remains open. */
  async install(): Promise<void> {
    if (this.progress !== null) {
      return;
    }
    this.progress = 0;
    try {
      await installUpdate((percent) => {
        this.progress = percent;
      });
    } finally {
      this.progress = null;
    }
  }
}

/**
 * Returns whether `serverVersion` is older than release `version`. The app should not upgrade
 * ahead of its server, which is updated independently by its operator.
 */
export function isServerOlder(serverVersion: string, version: string): boolean {
  const parse = (value: string) => {
    const [core = "", prerelease] = value.split("-", 2);
    return { numbers: core.split(".").map(Number), prerelease: prerelease !== undefined };
  };
  const server = parse(serverVersion);
  const release = parse(version);
  for (let index = 0; index < 3; index++) {
    const difference = (server.numbers[index] ?? 0) - (release.numbers[index] ?? 0);
    if (difference !== 0) {
      return difference < 0;
    }
  }
  // Updates only target stable releases, which sort after their corresponding prereleases.
  return server.prerelease && !release.prerelease;
}

/** Returns the GitHub release page URL for `version`. */
export function releaseUrl(version: string): string {
  return `https://github.com/SegaraRai/streamist/releases/tag/v${version}`;
}
