import { canUpdate, checkForUpdate, installUpdate, type AvailableUpdate } from "#platform/client";

/** An app may stay open for days. */
const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

/** Finds and installs new versions of the app. The browser always runs the server's version. */
export class AppUpdate {
  /** Whether this app can look for updates at all. */
  supported = $state(false);
  available = $state.raw<AvailableUpdate | null>(null);
  checking = $state(false);
  /** Whether the last check found nothing newer. */
  upToDate = $state(false);
  /** The downloaded share in percent while an update is on its way. */
  progress = $state<number | null>(null);

  async start(): Promise<void> {
    this.supported = await canUpdate();
    if (!this.supported) {
      return;
    }
    const check = () => {
      this.check().catch((error: unknown) => {
        // Offline, for example. The next check, or the one the user asks for, tries again.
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
      this.available = await checkForUpdate();
      this.upToDate = this.available === null;
    } finally {
      this.checking = false;
    }
  }

  /** Replaces the app, which closes and opens again. It returns only when the app stays open. */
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
 * Whether a server of `serverVersion` is older than the release `version`. An app should not get
 * ahead of its server, which its owner updates on their own schedule.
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
  // Updates are only offered to released versions, which follow their own prereleases.
  return server.prerelease && !release.prerelease;
}

/** The notes and files of a version. */
export function releaseUrl(version: string): string {
  return `https://github.com/SegaraRai/streamist/releases/tag/v${version}`;
}
