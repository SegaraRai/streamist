import { spawnSync } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const [profile, ...command] = process.argv.slice(2);
const profileConfigs: Record<string, string> = {
  production: "tauri.production.conf.json",
  debug: "tauri.conf.json",
};
const config = profile === undefined ? undefined : profileConfigs[profile];

if (!profile || !config || command.length === 0) {
  throw new Error("Usage: node scripts/native-profile.ts <production|debug> <Tauri command...>");
}

// rquickjs-sys uses bindgen for Android. Explicit headers also work when the
// developer's default clang targets the desktop instead of the NDK sysroot.
if (command[0] === "android") {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  const ndk =
    process.env.NDK_HOME ??
    process.env.ANDROID_NDK_HOME ??
    (sdk && join(sdk, "ndk", "29.0.14206865"));
  if (ndk) {
    const host =
      process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux";
    const llvm = join(ndk, "toolchains", "llvm", "prebuilt", host + "-x86_64").replaceAll(
      "\\",
      "/",
    );
    const headers = llvm + "/sysroot/usr/include";
    process.env.BINDGEN_EXTRA_CLANG_ARGS_aarch64_linux_android ??= `-I"${headers}" -I"${headers}/aarch64-linux-android" --target=aarch64-linux-android34`;
    if (process.platform === "win32") {
      process.env.LIBCLANG_PATH ??= llvm + "/bin";
    }
  }
}

const isAndroidInit = command[0] === "android" && command[1] === "init";
if (isAndroidInit) {
  // A generated Tauri Android project is bound to one application identifier. Recreate only this
  // ignored directory when switching profiles instead of layering Gradle flavors on top of Tauri.
  await rm(join(appRoot, "src-tauri", "gen", "android"), {
    recursive: true,
    force: true,
  });
}

// During development the host serves each new web build (`vp run --filter @streamist/web
// build:windows`, or `build:android`) instead of the embedded one, and reloads the window.
const isDev = command[0] === "dev" || (command[0] === "android" && command[1] === "dev");
if (isDev && !command.includes("--features")) {
  command.push("--features", "dev");
}

// The web application is built for each platform. CI does that in one place
// (.github/workflows/native-web.yml).
const buildWeb = `vp run --filter @streamist/web build:${command[0] === "android" ? "android" : "windows"}`;
const configs = [
  config,
  JSON.stringify({
    build: {
      beforeDevCommand: buildWeb,
      beforeBuildCommand: process.env.STREAMIST_NATIVE_WEB_PREBUILT === "true" ? null : buildWeb,
    },
  }),
];

// The Windows release bundles the transcoder next to the app for local import conversion.
// Other builds omit it; development builds use target/release if already built.
if (process.platform === "win32" && profile === "production" && command[0] === "build") {
  const directory = join(appRoot, "src-tauri", "binaries");
  await mkdir(directory, { recursive: true });
  await copyFile(
    process.env.STREAMIST_TRANSCODER ?? buildTranscoder(),
    join(directory, "streamist-transcoder-x86_64-pc-windows-msvc.exe"),
  );
  configs.push(
    JSON.stringify({
      bundle: {
        externalBin: ["binaries/streamist-transcoder"],
        resources: { "../../../crates/transcoder/LICENSES.txt": "LICENSES.txt" },
      },
    }),
  );
}

// When the updater signing key is present (CI only), generate updater signature artifacts
// required for self-updates (src-tauri/src/update.rs).
if (
  process.platform === "win32" &&
  profile === "production" &&
  command[0] === "build" &&
  process.env.TAURI_SIGNING_PRIVATE_KEY
) {
  configs.push(JSON.stringify({ bundle: { createUpdaterArtifacts: true } }));
}

/** Builds the standalone transcoder binary and returns its path. */
function buildTranscoder(): string {
  const root = join(appRoot, "..", "..");
  const build = spawnSync(
    "cargo",
    ["build", "--release", "--locked", "-p", "streamist-transcoder", "--no-default-features"],
    {
      cwd: root,
      stdio: "inherit",
    },
  );
  if (build.status !== 0) {
    throw build.error ?? new Error("Could not build the transcoder");
  }
  return join(root, "target", "release", "streamist-transcoder.exe");
}

const executable = join(appRoot, "node_modules/@tauri-apps/cli/tauri.js");
process.env.STREAMIST_NATIVE_PROFILE = profile;
const result = spawnSync(
  process.execPath,
  [executable, ...command, ...configs.flatMap((value) => ["--config", value])],
  {
    cwd: join(appRoot, "src-tauri"),
    env: process.env,
    stdio: "inherit",
  },
);

if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

if (isAndroidInit) {
  await import("./prepare-android-project.ts");
}
