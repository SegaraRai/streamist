import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { test } from "vite-plus/test";

import { generateFingerprints } from "./fingerprints.ts";

const execFileAsync = promisify(execFile);

async function fixture(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "streamist-fingerprints-"));
  await mkdir(resolve(root, "apps/web/src"), { recursive: true });
  await mkdir(resolve(root, "apps/api/src"), { recursive: true });
  await mkdir(resolve(root, "packages/core/src"), { recursive: true });
  await writeFile(resolve(root, "package.json"), "{}\n");
  await writeFile(resolve(root, "apps/web/src/app.ts"), "export const web = 1;\n");
  await writeFile(resolve(root, "apps/api/src/app.ts"), "export const api = 1;\n");
  await writeFile(resolve(root, "packages/core/src/index.ts"), "export const core = 1;\n");
  return root;
}

test("fingerprints are deterministic and isolate unrelated components", async () => {
  const root = await fixture();
  try {
    const first = await generateFingerprints(root);
    const second = await generateFingerprints(root);
    assert.deepEqual(second, first);

    await writeFile(resolve(root, "apps/web/src/app.ts"), "export const web = 2;\n");
    const changed = await generateFingerprints(root);
    assert.notEqual(changed.groups.web?.hash, first.groups.web?.hash);
    assert.equal(changed.groups.api?.hash, first.groups.api?.hash);
    assert.equal(changed.groups.transcoder?.hash, first.groups.transcoder?.hash);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("shared contracts invalidate both web and api release identities", async () => {
  const root = await fixture();
  try {
    const first = await generateFingerprints(root);
    await writeFile(resolve(root, "packages/core/src/index.ts"), "export const core = 2;\n");
    const changed = await generateFingerprints(root);
    assert.notEqual(changed.groups.web?.hash, first.groups.web?.hash);
    assert.notEqual(changed.groups.api?.hash, first.groups.api?.hash);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("platform-only native inputs do not invalidate the other platform", async () => {
  const root = await fixture();
  try {
    const androidSource = resolve(
      root,
      "crates/tauri-plugin-streamist-playback/android/src/main/PlaybackService.kt",
    );
    const androidIcon = resolve(
      root,
      "apps/native/src-tauri/icons/android/mipmap-mdpi/ic_launcher.png",
    );
    await mkdir(resolve(androidSource, ".."), { recursive: true });
    await mkdir(resolve(androidIcon, ".."), { recursive: true });
    await writeFile(androidSource, "class PlaybackService\n");
    await writeFile(androidIcon, "first icon\n");
    const first = await generateFingerprints(root);
    await writeFile(androidSource, "class PlaybackServiceChanged\n");
    await writeFile(androidIcon, "changed icon\n");
    const changed = await generateFingerprints(root);
    assert.equal(changed.groups.nativeWindows?.hash, first.groups.nativeWindows?.hash);
    assert.notEqual(changed.groups.nativeAndroid?.hash, first.groups.nativeAndroid?.hash);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the native scripts invalidate the server verification, not what the server ships", async () => {
  const root = await fixture();
  try {
    const script = resolve(root, "apps/native/scripts/native-profile.ts");
    await mkdir(resolve(script, ".."), { recursive: true });
    await writeFile(script, "export const profile = 1;\n");
    const first = await generateFingerprints(root);
    await writeFile(script, "export const profile = 2;\n");
    const changed = await generateFingerprints(root);
    assert.notEqual(changed.groups.serverVerification?.hash, first.groups.serverVerification?.hash);
    for (const component of ["web", "api", "infrastructure"]) {
      assert.equal(changed.groups[component]?.hash, first.groups[component]?.hash);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the crates of the native library invalidate only the native apps and what reads them", async () => {
  const root = await fixture();
  try {
    for (const path of ["crates/library/src/read.rs", "crates/search/src/fold.rs"]) {
      const source = resolve(root, path);
      await mkdir(resolve(source, ".."), { recursive: true });
      await writeFile(source, "// 1\n");
      const first = await generateFingerprints(root);
      await writeFile(source, "// 2\n");
      const changed = await generateFingerprints(root);
      for (const group of [
        "libraryRustVerification",
        "nativeRustVerification",
        "nativeWindows",
        "nativeAndroid",
        "serverVerification",
      ]) {
        assert.notEqual(changed.groups[group]?.hash, first.groups[group]?.hash, group);
      }
      for (const group of ["web", "api", "transcoderVerification", "infrastructure"]) {
        assert.equal(changed.groups[group]?.hash, first.groups[group]?.hash, group);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only what the Rust code reads of the web app and the core invalidates its verification", async () => {
  const root = await fixture();
  try {
    let previous = await generateFingerprints(root);
    const changedBy = async (path: string) => {
      await mkdir(resolve(root, path, ".."), { recursive: true });
      await writeFile(resolve(root, path), "{}\n");
      const before = previous;
      previous = await generateFingerprints(root);
      return ["libraryRustVerification", "nativeRustVerification"].filter(
        (group) => previous.groups[group]?.hash !== before.groups[group]?.hash,
      );
    };
    const both = ["libraryRustVerification", "nativeRustVerification"];
    assert.deepEqual(await changedBy("packages/core/src/search/cases.json"), both);
    assert.deepEqual(await changedBy("packages/core/src/search/ja/word-readings.json"), both);
    assert.deepEqual(await changedBy("Cargo.lock"), both);
    assert.deepEqual(await changedBy("apps/web/src/lib/i18n/locales/native/ja.json"), [
      "nativeRustVerification",
    ]);
    assert.deepEqual(await changedBy("packages/core/src/search/matcher.ts"), []);
    assert.deepEqual(await changedBy("apps/web/src/app.ts"), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unclassified source files conservatively invalidate every deployable component", async () => {
  const root = await fixture();
  try {
    const first = await generateFingerprints(root);
    await mkdir(resolve(root, "new-runtime"), { recursive: true });
    await writeFile(resolve(root, "new-runtime/index.ts"), "export const value = 1;\n");
    const changed = await generateFingerprints(root);
    for (const component of ["web", "api", "transcoder", "nativeRelease", "infrastructure"]) {
      assert.notEqual(
        changed.groups[component]?.hash,
        first.groups[component]?.hash,
        `${component} should include unclassified inputs`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("gitignored generated files do not affect release identities", async () => {
  const root = await fixture();
  try {
    await writeFile(resolve(root, ".gitignore"), "generated/\n");
    await execFileAsync("git", ["init"], { cwd: root });
    await execFileAsync("git", ["add", "."], { cwd: root });
    const first = await generateFingerprints(root);

    await mkdir(resolve(root, "generated"), { recursive: true });
    await writeFile(resolve(root, "generated/output.ts"), "export const generated = 1;\n");
    const second = await generateFingerprints(root);
    assert.deepEqual(second, first);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
