import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const SCHEMA_VERSION = 1;
const DEFAULT_OUTPUT = "node_modules/.cache/streamist/component-fingerprints.json";
const execFileAsync = promisify(execFile);

const excludedDirectoryNames = new Set([
  ".alchemy",
  ".cloudflare",
  ".dev-certs",
  ".git",
  ".svelte-kit",
  ".signing",
  ".vite-hooks",
  ".wrangler",
  "build",
  "coverage",
  "dist",
  "gen",
  "logs",
  "node_modules",
  "target",
  "tmp",
]);

const excludedFile = (name: string): boolean =>
  name === ".env" ||
  name.startsWith(".env.") ||
  /\.(?:db|local|log|sqlite|sqlite-shm|sqlite-wal)$/u.test(name);

type Matcher = (path: string) => boolean;

const exact =
  (...paths: string[]): Matcher =>
  (path) =>
    paths.includes(path);
const beneath =
  (...directories: string[]): Matcher =>
  (path) =>
    directories.some((directory) => path === directory || path.startsWith(`${directory}/`));
const any =
  (...predicates: Matcher[]): Matcher =>
  (path) =>
    predicates.some((predicate) => predicate(path));
const except =
  (predicate: Matcher, excluded: Matcher): Matcher =>
  (path) =>
    predicate(path) && !excluded(path);

const nativeAndroidIcons = any(
  beneath("apps/native/src-tauri/icons/android"),
  exact(
    "apps/native/src-tauri/icons/android-background.svg",
    "apps/native/src-tauri/icons/android-foreground.svg",
    "apps/native/src-tauri/icons/android-monochrome.svg",
    "apps/native/src-tauri/icons/icon-manifest.json",
  ),
);

const sourceDefinitions: Record<string, Matcher> = {
  dependencies: any(
    exact("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"),
    beneath("patches"),
  ),
  core: beneath("packages/core"),
  client: beneath("packages/client"),
  web: any(beneath("apps/web"), exact("tools/ci/src/verify-web-release.ts")),
  api: beneath("apps/api"),
  transcoder: any(
    beneath("crates/transcoder", "crates/media", "crates/media-sys", "crates/tak", "crates/tta"),
    exact("Cargo.toml", "Cargo.lock", ".dockerignore", "rust-toolchain.toml"),
  ),
  nativeFrontend: except(
    beneath("apps/native"),
    any(
      beneath("apps/native/src-tauri"),
      exact(
        "apps/native/scripts/native-profile.mjs",
        "apps/native/scripts/prepare-android-project.mjs",
      ),
    ),
  ),
  nativeRustCommon: except(
    any(
      beneath("apps/native/src-tauri", "crates/tauri-plugin-streamist-playback"),
      exact("Cargo.toml", "Cargo.lock", "rust-toolchain.toml"),
    ),
    any(
      beneath(
        "apps/native/src-tauri/icons/taskbar",
        "crates/tauri-plugin-streamist-playback/android",
      ),
      nativeAndroidIcons,
      exact("apps/native/src-tauri/tauri.windows.conf.json"),
    ),
  ),
  nativeWindowsPlatform: any(
    beneath("apps/native/src-tauri/icons/taskbar"),
    exact("apps/native/src-tauri/tauri.windows.conf.json"),
  ),
  nativeAndroidPlatform: any(
    beneath("crates/tauri-plugin-streamist-playback/android"),
    nativeAndroidIcons,
    exact(
      "apps/native/scripts/native-profile.mjs",
      "apps/native/scripts/prepare-android-project.mjs",
    ),
  ),
  nativeRelease: any(exact(".github/workflows/build.yml", ".github/workflows/release.yml")),
  infrastructure: any(beneath("deploy"), exact(".github/workflows/deploy.yml")),
  tooling: any(
    beneath("packages/cli", "tools", ".changeset"),
    beneath(".github/actions/component-fingerprints"),
    exact(
      "vite.config.ts",
      ".github/workflows/test.yml",
      ".github/workflows/version-pr.yml",
      ".vscode/settings.json",
      "tsconfig.json",
    ),
  ),
  documentation: (path) => /(?:^|\/)README\.md$/u.test(path) || path.startsWith("docs/"),
  metadata: exact(".gitattributes", ".gitignore", "AGENTS.md"),
};

interface SourceFingerprint {
  hash: string;
  inputs: string[];
}

interface GroupFingerprint {
  hash: string;
  dependencies: string[];
}

export interface Fingerprints {
  schemaVersion: number;
  sources: Record<string, SourceFingerprint>;
  groups: Record<string, GroupFingerprint>;
  repository: SourceFingerprint;
}

const groupDefinitions: Record<string, string[]> = {
  web: ["dependencies", "core", "client", "web", "unclassified"],
  api: ["dependencies", "core", "api", "unclassified"],
  transcoder: ["transcoder", "unclassified"],
  // The native frontend is the web application built for the fetchlet runtime.
  nativeFrontend: ["dependencies", "core", "client", "web", "nativeFrontend", "unclassified"],
  nativeWindows: ["nativeFrontend", "nativeRustCommon", "nativeWindowsPlatform", "nativeRelease"],
  nativeAndroid: ["nativeFrontend", "nativeRustCommon", "nativeAndroidPlatform", "nativeRelease"],
  nativeRelease: ["nativeWindows", "nativeAndroid"],
  infrastructure: ["dependencies", "infrastructure", "unclassified"],
  tooling: ["dependencies", "tooling", "unclassified"],
  serverVerification: ["web", "api", "infrastructure", "tooling"],
  transcoderVerification: ["transcoder", "tooling"],
  nativeFrontendVerification: ["nativeFrontend", "tooling"],
  nativeWindowsVerification: ["nativeWindows", "tooling"],
  nativeAndroidVerification: ["nativeAndroid", "tooling"],
};

const normalizePath = (path: string): string => path.split(sep).join("/");

async function listFiles(root: string, directory = root): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.toSorted((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )) {
    if (entry.isDirectory() && excludedDirectoryNames.has(entry.name)) {
      continue;
    }
    const absolutePath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(root, absolutePath)));
    } else if (entry.isFile() && !excludedFile(entry.name)) {
      files.push(normalizePath(relative(root, absolutePath)));
    }
  }
  return files;
}

/**
 * Commits of the Git submodules (the vendored C libraries), by path. A submodule is fingerprinted
 * by its pinned commit, not by the files of its checkout.
 */
const submoduleCommits = new Map<string, string>();

async function listSubmodules(root: string): Promise<string[]> {
  const { stdout } = await execFileAsync("git", ["ls-files", "-z", "--stage"], {
    cwd: root,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  const paths: string[] = [];
  for (const entry of stdout.toString("utf8").split("\0")) {
    const match = /^160000 ([0-9a-f]+) \d+\t(.+)$/u.exec(entry);
    if (match?.[1] && match[2]) {
      const path = normalizePath(match[2]);
      submoduleCommits.set(path, match[1]);
      paths.push(path);
    }
  }
  return paths;
}

async function listSourceFiles(root: string): Promise<string[]> {
  try {
    const { stdout: topLevelOutput } = await execFileAsync(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd: root, encoding: "utf8" },
    );
    if (resolve(topLevelOutput.trim()) !== resolve(root)) {
      return listFiles(root);
    }

    const { stdout } = await execFileAsync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, encoding: "buffer", maxBuffer: 16 * 1024 * 1024 },
    );
    const included = new Set(
      stdout.toString("utf8").split("\0").filter(Boolean).map(normalizePath),
    );
    const submodules = await listSubmodules(root);
    const insideSubmodule = (path: string) =>
      submodules.some((submodule) => path.startsWith(`${submodule}/`));
    return [
      ...(await listFiles(root)).filter((path) => included.has(path) && !insideSubmodule(path)),
      ...submodules,
    ].toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  } catch {
    return listFiles(root);
  }
}

function digestParts(parts: readonly (readonly [string, string | Buffer])[]): string {
  const hash = createHash("sha256");
  for (const [name, contents] of parts) {
    const nameBuffer = Buffer.from(name);
    const contentsBuffer = typeof contents === "string" ? Buffer.from(contents) : contents;
    hash.update(`${nameBuffer.length}:`);
    hash.update(nameBuffer);
    hash.update(`${contentsBuffer.length}:`);
    hash.update(contentsBuffer);
  }
  return hash.digest("hex");
}

async function fingerprintFiles(root: string, files: readonly string[]): Promise<string> {
  const parts = await Promise.all(
    files.map(async (path) => {
      const commit = submoduleCommits.get(path);
      return [path, commit ? `submodule ${commit}` : await readFile(resolve(root, path))] as const;
    }),
  );
  return digestParts(parts);
}

export async function generateFingerprints(root: string): Promise<Fingerprints> {
  const absoluteRoot = resolve(root);
  const files = await listSourceFiles(absoluteRoot);
  const sources: Record<string, SourceFingerprint> = {};

  for (const [name, matches] of Object.entries(sourceDefinitions)) {
    const inputs = files.filter(matches);
    sources[name] = {
      hash: await fingerprintFiles(absoluteRoot, inputs),
      inputs,
    };
  }

  const classifiedFiles = new Set(Object.values(sources).flatMap(({ inputs }) => inputs));
  const unclassifiedInputs = files.filter((path) => !classifiedFiles.has(path));
  sources.unclassified = {
    hash: await fingerprintFiles(absoluteRoot, unclassifiedInputs),
    inputs: unclassifiedInputs,
  };

  const groups: Record<string, GroupFingerprint> = {};
  for (const [name, dependencies] of Object.entries(groupDefinitions)) {
    const parts = dependencies.map((dependency) => {
      const fingerprint = groups[dependency] ?? sources[dependency];
      if (!fingerprint) {
        throw new Error(`Unknown fingerprint dependency: ${dependency}`);
      }
      return [dependency, fingerprint.hash] as const;
    });
    groups[name] = { hash: digestParts(parts), dependencies };
  }

  const repositoryHash = await fingerprintFiles(absoluteRoot, files);
  return {
    schemaVersion: SCHEMA_VERSION,
    sources,
    groups,
    repository: { hash: repositoryHash, inputs: files },
  };
}

async function appendLines(path: string | undefined, lines: readonly string[]): Promise<void> {
  if (!path) {
    return;
  }
  await mkdir(dirname(resolve(path)), { recursive: true });
  const existing = await readFile(path, "utf8").catch(() => "");
  await writeFile(path, `${existing}${lines.join("\n")}\n`);
}

interface Options {
  root: string;
  output: string;
  githubOutput: string | undefined;
  githubEnv: string | undefined;
}

const optionKeys: Record<string, keyof Options> = {
  "--root": "root",
  "--output": "output",
  "--github-output": "githubOutput",
  "--github-env": "githubEnv",
};

function parseArguments(argv: readonly string[]): Options {
  const options: Options = {
    root: process.cwd(),
    output: DEFAULT_OUTPUT,
    githubOutput: undefined,
    githubEnv: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";
    const value = argv[index + 1];
    if (argument.startsWith("--")) {
      const key = optionKeys[argument];
      if (!key || !value) {
        throw new Error(`Invalid argument: ${argument}`);
      }
      options[key] = value;
      index += 1;
    } else {
      throw new Error(`Invalid argument: ${argument}`);
    }
  }
  return options;
}

function groupHash(fingerprints: Fingerprints, name: string): string {
  const group = fingerprints.groups[name];
  if (!group) {
    throw new Error(`Unknown fingerprint group: ${name}`);
  }
  return group.hash;
}

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  const current = await generateFingerprints(options.root);
  const outputPath = resolve(options.root, options.output);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(current, null, 2)}\n`);

  const outputLines = [];
  for (const [name, fingerprint] of Object.entries(current.groups)) {
    const outputName = name.replaceAll(/[A-Z]/gu, (character) => `_${character.toLowerCase()}`);
    outputLines.push(`${outputName}_hash=${fingerprint.hash}`);
  }
  await appendLines(options.githubOutput, outputLines);

  await appendLines(options.githubEnv, [
    `STREAMIST_WEB_RELEASE_ID=${groupHash(current, "web")}`,
    `STREAMIST_API_RELEASE_ID=${groupHash(current, "api")}`,
    `STREAMIST_TRANSCODER_RELEASE_ID=${groupHash(current, "transcoder")}`,
    `STREAMIST_NATIVE_RELEASE_ID=${groupHash(current, "nativeRelease")}`,
  ]);

  console.info(
    JSON.stringify(
      {
        output: normalizePath(relative(process.cwd(), outputPath)),
        hashes: Object.fromEntries(
          Object.entries(current.groups).map(([name, value]) => [name, value.hash]),
        ),
      },
      null,
      2,
    ),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  await main();
}
