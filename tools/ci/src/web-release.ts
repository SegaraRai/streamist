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

async function verifyLocal(directory: string): Promise<string> {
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

async function verifyRemote(url: string): Promise<string> {
  const pageUrl = new URL(url);
  pageUrl.searchParams.set("release-check", Date.now().toString());
  const page = await fetch(pageUrl, {
    cache: "no-store",
    headers: { "cache-control": "no-cache" },
  });
  if (!page.ok) {
    throw new Error(`Page request failed: ${String(page.status)} ${page.statusText}`);
  }

  const html = await page.text();
  const serverHash = requireSingle(matches(html, clientGlobalPattern), "HTML payload hash");
  const references = `${page.headers.get("link") ?? ""}\n${html}`;
  const assetPaths = new Set(
    [...references.matchAll(/(?:^|[<(\s"'])(\.?\/?_app\/immutable\/[^"' >,;]+\.js)/gm)].map(
      (match) => match[1] ?? "",
    ),
  );
  if (assetPaths.size === 0) {
    throw new Error("HTML did not reference any JavaScript assets");
  }

  assetPaths.add("/service-worker.js");
  const clientHashes = new Set<string>();
  await Promise.all(
    [...assetPaths].map(async (path) => {
      const assetUrl = new URL(path, page.url);
      const response = await fetch(assetUrl, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`Asset request failed: ${assetUrl.href} (${String(response.status)})`);
      }
      for (const hash of matches(await response.text(), clientGlobalPattern)) {
        clientHashes.add(hash);
      }
    }),
  );

  const clientHash = requireSingle(clientHashes, "client payload hash");
  if (serverHash !== clientHash) {
    throw new Error(`Split web deployment: server=${serverHash}, client=${clientHash}`);
  }
  return serverHash;
}

/**
 * Checks that the server and the client of a web build, or of the deployment at an `https://`
 * URL, come from the same build, and returns their payload hash.
 */
export async function verifyWebRelease(target: string): Promise<string> {
  return target.startsWith("https://") ? verifyRemote(target) : verifyLocal(resolve(target));
}
