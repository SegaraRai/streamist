import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { standaloneDirectory } from "../shared/standalone.ts";

/** Platforms with a prebuilt transcoder, published as `@streamist/cli-<platform>-<arch>`. */
export const TRANSCODER_PLATFORMS = ["win32-x64", "linux-x64", "linux-arm64", "darwin-arm64"];

export function transcoderFilename(platform: string = process.platform): string {
  return platform === "win32" ? "streamist-transcoder.exe" : "streamist-transcoder";
}

export interface LocateOptions {
  /** `--transcoder`, then `STREAMIST_TRANSCODER`. */
  explicit?: string | undefined;
  platform?: string;
  arch?: string;
  /** Resolves a package's `package.json`; throws when the package is not installed. */
  resolve?: (specifier: string) => string;
  exists?: (path: string) => boolean;
  /** Directories searched after the platform package, for running from a checkout. */
  fallbacks?: string[];
  /** The directory of a standalone executable, searched first. */
  standalone?: string | undefined;
}

const require = createRequire(import.meta.url);
// dist/streamist.mjs → the cargo workspace's target directory in a checkout.
const checkoutTarget = fileURLToPath(new URL("../../../target", import.meta.url));

/**
 * Find the transcoder binary: an explicit path, the binary next to a standalone executable, the
 * platform package installed with the CLI, or a cargo build in this checkout. Local transcoding never falls back to the cloud, so a missing
 * binary is an error that says how to provide one.
 */
export function locateTranscoder({
  explicit,
  platform = process.platform,
  arch = process.arch,
  resolve = (specifier) => require.resolve(specifier),
  exists = existsSync,
  fallbacks = [join(checkoutTarget, "release"), join(checkoutTarget, "debug")],
  standalone = standaloneDirectory,
}: LocateOptions = {}): string {
  if (explicit) {
    if (!exists(explicit)) {
      throw new Error(`Transcoder not found: ${explicit}`);
    }
    return explicit;
  }
  const filename = transcoderFilename(platform);
  const target = `${platform}-${arch}`;
  const candidates: string[] = standalone ? [join(standalone, filename)] : [];
  if (TRANSCODER_PLATFORMS.includes(target)) {
    try {
      candidates.push(join(dirname(resolve(`@streamist/cli-${target}/package.json`)), filename));
    } catch {
      // Not installed: npm skips optional dependencies for other platforms or when told to.
    }
  }
  candidates.push(...fallbacks.map((directory) => join(directory, filename)));
  const found = candidates.find((candidate) => exists(candidate));
  if (!found) {
    throw new Error(
      TRANSCODER_PLATFORMS.includes(target)
        ? `The transcoder for ${target} is missing. Reinstall @streamist/cli with optional dependencies, or pass --transcoder.`
        : `No prebuilt transcoder for ${target}. Build one with "cargo build --release -p streamist-transcoder --no-default-features" and pass --transcoder.`,
    );
  }
  return found;
}
