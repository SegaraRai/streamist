import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { test } from "vite-plus/test";

import { verifyRouteContracts } from "./routes.ts";

async function write(path: string, contents = "<main />"): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

interface Roots {
  routesRoot: string;
  nativeServer: string;
  workerFirst: readonly string[];
  remoteFunctions: boolean;
}

async function withRoutes(run: (roots: Roots) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "streamist-routes-"));
  const routesRoot = join(root, "routes");
  const nativeServer = join(root, "server.ts");
  try {
    await mkdir(routesRoot);
    await write(nativeServer, 'const WEB_ONLY_ROUTE_PREFIX = "/(public)/oauth/";\n');
    await run({
      routesRoot,
      nativeServer,
      workerFirst: ["/", "/oauth/*"],
      remoteFunctions: false,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("accepts grouped routes and Web-only routes the native platform refuses", () =>
  withRoutes(async (roots) => {
    await write(join(roots.routesRoot, "(app)", "+page.svelte"));
    await write(join(roots.routesRoot, "(public)", "oauth", "consent", "+page.svelte"));
    const result = verifyRouteContracts({
      ...roots,
      webOnlyRoutes: new Map([["/oauth/consent", "public"]]),
      loadExceptions: new Set(),
    });
    assert.deepEqual(result, { shared: 1, webOnly: 1 });
  }));

test("rejects unclassified pages and load functions", () =>
  withRoutes(async (roots) => {
    await write(join(roots.routesRoot, "(app)", "albums", "+page.svelte"));
    await write(join(roots.routesRoot, "(app)", "albums", "+page.ts"));
    await write(join(roots.routesRoot, "loose", "+page.svelte"));
    assert.throws(
      () => verifyRouteContracts({ ...roots, webOnlyRoutes: new Map(), loadExceptions: new Set() }),
      /must live in an \(app\) or \(public\).*defines a load function/su,
    );
  }));

test("rejects refused routes that are not declared Web-only", () =>
  withRoutes(async (roots) => {
    await write(join(roots.routesRoot, "(public)", "oauth", "consent", "+page.svelte"));
    assert.throws(
      () => verifyRouteContracts({ ...roots, webOnlyRoutes: new Map(), loadExceptions: new Set() }),
      /refused by the native platform but not declared Web-only/u,
    );
  }));

test("rejects stale exceptions", () =>
  withRoutes(async (roots) => {
    assert.throws(
      () =>
        verifyRouteContracts({
          ...roots,
          webOnlyRoutes: new Map([["/removed", "public"]]),
          loadExceptions: new Set(["/login/+page.server.ts"]),
        }),
      /Load exception is stale.*Web-only route exception is stale/su,
    );
  }));

test("rejects pages that Static Assets would answer before the Worker", () =>
  withRoutes(async (roots) => {
    await write(join(roots.routesRoot, "(public)", "register", "+page.svelte"));
    assert.throws(
      () => verifyRouteContracts({ ...roots, webOnlyRoutes: new Map(), loadExceptions: new Set() }),
      /Route \/register is not in runWorkerFirst/u,
    );
  }));

test("rejects remote functions that Static Assets would answer before the Worker", () =>
  withRoutes(async (roots) => {
    assert.throws(
      () =>
        verifyRouteContracts({
          ...roots,
          webOnlyRoutes: new Map(),
          loadExceptions: new Set(),
          remoteFunctions: true,
        }),
      /Remote functions are not in runWorkerFirst/u,
    );
    verifyRouteContracts({
      ...roots,
      webOnlyRoutes: new Map(),
      loadExceptions: new Set(),
      workerFirst: [...roots.workerFirst, "/_app/remote/*"],
      remoteFunctions: true,
    });
  }));
