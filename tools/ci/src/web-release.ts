import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const clientGlobalPattern = /__sveltekit_([a-z0-9]+)/g;
const forbiddenFixtureMarkers = [
  "/media/fixtures/",
  "streamist_fixture_profile",
  "streamist_preview_scenario",
  "Preview scenarios",
];

function matches(source: string, pattern: RegExp): Set<string> {
  return new Set([...source.matchAll(pattern)].map((match) => match[1] ?? ""));
}

function requireSingle(values: Set<string>, description: string): string {
  if (values.size !== 1) {
    throw new Error(`Expected one ${description}, found: ${[...values].join(", ") || "none"}`);
  }
  return [...values][0] ?? "";
}

async function javascriptFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = resolve(directory, entry.name);
      return entry.isDirectory()
        ? javascriptFiles(path)
        : Promise.resolve(entry.name.endsWith(".js") ? [path] : ([] as string[]));
    }),
  );
  return nested.flat();
}

/**
 * Checks that the server and the client in a web build directory come from the same build, and
 * returns their payload hash.
 */
export async function verifyWebRelease(directory: string): Promise<string> {
  const serverFiles = await javascriptFiles(resolve(directory, "bundle/server"));
  const clientFiles = await javascriptFiles(resolve(directory, "assets"));
  const serverHashes = new Set<string>();
  for (const file of serverFiles) {
    const source = await readFile(file, "utf8");
    for (const marker of forbiddenFixtureMarkers) {
      if (source.includes(marker)) {
        throw new Error(`Product server bundle contains fixture marker "${marker}": ${file}`);
      }
    }
    for (const hash of matches(source, clientGlobalPattern)) {
      serverHashes.add(hash);
    }
  }
  for (const file of clientFiles) {
    const source = await readFile(file, "utf8");
    for (const marker of forbiddenFixtureMarkers) {
      if (source.includes(marker)) {
        throw new Error(`Product client bundle contains fixture marker "${marker}": ${file}`);
      }
    }
  }

  const manifest = await readFile(resolve(directory, "bundle/server.js"), "utf8");
  const entries = await readdir(resolve(directory, "assets/_app/immutable/entry"));
  if (!entries.length || entries.some((name) => name.endsWith(".js") && !manifest.includes(name))) {
    throw new Error("Client entries do not match the Worker manifest");
  }
  const clientHashes = matches(
    await readFile(resolve(directory, "assets/service-worker.js"), "utf8"),
    clientGlobalPattern,
  );
  const serverHash = requireSingle(serverHashes, "server payload hash");
  const clientHash = requireSingle(clientHashes, "client payload hash");
  if (serverHash !== clientHash) {
    throw new Error(`Split web build: server=${serverHash}, client=${clientHash}`);
  }
  return serverHash;
}
