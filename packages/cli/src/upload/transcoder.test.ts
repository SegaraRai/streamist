import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { locateTranscoder } from "./transcoder.ts";

const installed = join("node_modules", "@streamist", "cli-win32-x64");

function options(files: string[], packages: Record<string, string> = {}) {
  return {
    platform: "win32",
    arch: "x64",
    exists: (path: string) => files.includes(path),
    resolve: (specifier: string) => {
      const found = packages[specifier];
      if (!found) {
        throw new Error("MODULE_NOT_FOUND");
      }
      return found;
    },
    fallbacks: ["target/release", "target/debug"],
  };
}

describe("locating the transcoder", () => {
  it("prefers an explicit path and rejects one that does not exist", () => {
    expect(locateTranscoder({ ...options(["custom.exe"]), explicit: "custom.exe" })).toBe(
      "custom.exe",
    );
    expect(() => locateTranscoder({ ...options([]), explicit: "missing.exe" })).toThrow(
      "Transcoder not found: missing.exe",
    );
  });

  it("uses the platform package before a checkout build", () => {
    const binary = join(installed, "streamist-transcoder.exe");
    expect(
      locateTranscoder(
        options([binary, join("target/release", "streamist-transcoder.exe")], {
          "@streamist/cli-win32-x64/package.json": join(installed, "package.json"),
        }),
      ),
    ).toBe(binary);
  });

  it("uses the binary next to a standalone executable first", () => {
    const binary = join("standalone", "streamist-transcoder.exe");
    expect(
      locateTranscoder({
        ...options([binary, join(installed, "streamist-transcoder.exe")], {
          "@streamist/cli-win32-x64/package.json": join(installed, "package.json"),
        }),
        standalone: "standalone",
      }),
    ).toBe(binary);
  });

  it("falls back to release, then debug cargo builds", () => {
    expect(locateTranscoder(options([join("target/debug", "streamist-transcoder.exe")]))).toBe(
      join("target/debug", "streamist-transcoder.exe"),
    );
  });

  it("explains how to get a binary when none is available", () => {
    expect(() => locateTranscoder(options([]))).toThrow("Reinstall @streamist/cli");
    expect(() => locateTranscoder({ ...options([]), platform: "freebsd", arch: "x64" })).toThrow(
      "No prebuilt transcoder for freebsd-x64",
    );
  });

  it("drops the .exe suffix off Windows", () => {
    expect(
      locateTranscoder({
        ...options([join("target/release", "streamist-transcoder")]),
        platform: "linux",
      }),
    ).toBe(join("target/release", "streamist-transcoder"));
  });
});

it("ships a package for every platform the CLI looks for", async () => {
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { optionalDependencies: Record<string, string> };
  const packaged = Object.keys(manifest.optionalDependencies)
    .map((name) => name.replace("@streamist/cli-", ""))
    .toSorted();
  const { TRANSCODER_PLATFORMS } = await import("./transcoder.ts");
  expect(packaged).toEqual(TRANSCODER_PLATFORMS.toSorted());
  for (const target of TRANSCODER_PLATFORMS) {
    const platform = JSON.parse(
      await readFile(
        new URL(`../../../cli-native/${target}/package.json`, import.meta.url),
        "utf8",
      ),
    ) as { name: string; os: string[]; cpu: string[] };
    expect(platform.name).toBe(`@streamist/cli-${target}`);
    expect(`${platform.os[0]}-${platform.cpu[0]}`).toBe(target);
  }
});
