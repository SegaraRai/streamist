import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const SCHEMA_VERSION = 1;
const execFileAsync = promisify(execFile);

const excludedDirectoryNames = new Set([
  ".alchemy",
  ".cloudflare",
  ".dev-certs",
  ".git",
  ".reylo-dev",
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
  player: beneath("packages/player"),
  web: any(
    beneath("apps/web"),
    exact("tools/ci/src/web-release.ts", "tools/ci/src/bin/verify-web-release.ts"),
  ),
  api: beneath("apps/api"),
  transcoder: any(
    beneath("crates/transcoder", "crates/media", "crates/media-sys", "crates/tak", "crates/tta"),
    exact("Cargo.toml", "Cargo.lock", ".dockerignore", "rust-toolchain.toml"),
  ),
  nativeFrontend: except(
    any(beneath("apps/native"), exact(".github/workflows/native-web.yml")),
    any(
      beneath("apps/native/src-tauri"),
      exact(
        "apps/native/scripts/native-profile.ts",
        "apps/native/scripts/prepare-android-project.ts",
      ),
    ),
  ),
  // TypeScript of the other components, which the server verification checks with the rest of the
  // workspace.
  otherScripts: any(
    beneath("apps/native/scripts", "crates/transcoder/scripts"),
    exact("apps/native/package.json", "apps/native/tsconfig.json", "apps/native/vite.config.ts"),
  ),
  // Only the native apps use these crates, but the server verification compares them with the core.
  nativeLibrary: beneath("crates/library", "crates/search"),
  cargoWorkspace: exact("Cargo.toml", "Cargo.lock", "rust-toolchain.toml"),
  nativeRustCommon: except(
    any(
      beneath(
        "apps/native/src-tauri",
        "crates/tauri-plugin-streamist-playback",
        "crates/tauri-plugin-streamist-update",
      ),
      exact("Cargo.toml", "Cargo.lock", "rust-toolchain.toml"),
    ),
    any(
      beneath(
        "apps/native/src-tauri/icons/taskbar",
        "crates/tauri-plugin-streamist-playback/android",
        "crates/tauri-plugin-streamist-update/android",
      ),
      nativeAndroidIcons,
      beneath("apps/native/src-tauri/windows"),
      exact("apps/native/src-tauri/tauri.windows.conf.json"),
    ),
  ),
  nativeWindowsPlatform: any(
    beneath("apps/native/src-tauri/icons/taskbar", "apps/native/src-tauri/windows"),
    exact("apps/native/src-tauri/tauri.windows.conf.json"),
  ),
  nativeAndroidPlatform: any(
    beneath(
      "crates/tauri-plugin-streamist-playback/android",
      "crates/tauri-plugin-streamist-update/android",
    ),
    nativeAndroidIcons,
    exact(
      "apps/native/scripts/native-profile.ts",
      "apps/native/scripts/prepare-android-project.ts",
    ),
  ),
  // What the Rust code of the native apps reads from outside its crates.
  searchData: (path) => path.startsWith("packages/core/src/search/") && path.endsWith(".json"),
  nativeWords: beneath("apps/web/src/lib/i18n/locales/native"),
  nativeRelease: any(exact(".github/workflows/build.yml", ".github/workflows/release.yml")),
  infrastructure: any(beneath("deploy"), exact(".github/workflows/deploy.yml")),
  tooling: any(
    beneath("packages/cli", "tools"),
    beneath(".github/actions"),
    exact(
      "vite.config.ts",
      "vite.cache-inputs.ts",
      "vite.test-limits.ts",
      ".github/workflows/test.yml",
      ".github/workflows/version-pr.yml",
      ".vscode/settings.json",
      "tsconfig.json",
    ),
  ),
  // Pending changes affect only the repository checks, which the server verification runs.
  changes: beneath(".changeset"),
  documentation: (path) => /(?:^|\/)README\.md$/u.test(path) || path.startsWith("docs/"),
  metadata: exact(".gitattributes", ".gitignore", "AGENTS.md", "LICENSE"),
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
  web: ["dependencies", "core", "client", "player", "web", "unclassified"],
  api: ["dependencies", "core", "api", "unclassified"],
  transcoder: ["transcoder", "unclassified"],
  // The native frontend is the web application built for the fetchlet runtime.
  nativeFrontend: [
    "dependencies",
    "core",
    "client",
    "player",
    "web",
    "nativeFrontend",
    "unclassified",
  ],
  nativeWindows: [
    "nativeFrontend",
    "nativeLibrary",
    "nativeRustCommon",
    "nativeWindowsPlatform",
    "nativeRelease",
  ],
  nativeAndroid: [
    "nativeFrontend",
    "nativeLibrary",
    "nativeRustCommon",
    "nativeAndroidPlatform",
    "nativeRelease",
  ],
  nativeRelease: ["nativeWindows", "nativeAndroid"],
  // The host with a stub in place of the web build.
  nativeRust: [
    "nativeLibrary",
    "nativeRustCommon",
    "searchData",
    "nativeWords",
    "nativeWindowsPlatform",
  ],
  infrastructure: ["dependencies", "infrastructure", "unclassified"],
  tooling: ["dependencies", "tooling", "unclassified"],
  serverVerification: [
    "web",
    "api",
    "infrastructure",
    "tooling",
    "nativeLibrary",
    "otherScripts",
    "changes",
  ],
  transcoderVerification: ["transcoder", "tooling"],
  libraryRustVerification: ["nativeLibrary", "cargoWorkspace", "searchData", "tooling"],
  nativeRustVerification: ["nativeRust", "tooling"],
  nativeWindowsVerification: ["nativeWindows", "tooling"],
  nativeAndroidVerification: ["nativeAndroid", "tooling"],
};

export const normalizePath = (path: string): string => path.split(sep).join("/");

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
