import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// One SvelteKit route tree serves the Web and the native app (apps/web, built with
// `--mode native` for the Tauri host). This check keeps its structural rules:
//
// - every page lives in the (app) or (public) group, which decides authentication;
// - pages read data through remote functions, so `load` files are exceptions;
// - routes the native platform refuses are exactly the declared Web-only routes;
// - every page runs the Worker first (`runWorkerFirst` in apps/web/cloudflare.config.ts), since
//   Static Assets would otherwise answer it with a 404; so does the endpoint browsers call
//   remote functions through.

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const defaultRoutesRoot = resolve(repositoryRoot, "apps/web/src/routes");
const defaultNativeServer = resolve(repositoryRoot, "apps/web/src/platform/native/server.ts");
const defaultWorkerConfig = resolve(repositoryRoot, "apps/web/cloudflare.config.ts");
const defaultSourceRoot = resolve(repositoryRoot, "apps/web/src");
// SvelteKit's `${base}/${appDir}/remote/${id}`, with the default appDir.
const remoteFunctionPath = "/_app/remote/x";

const defaultWebOnlyRoutes = new Map([
  ["/oauth/consent", "public"],
  ["/oauth/native/android/callback", "public"],
  ["/register", "public"],
]);
// A server load that only redirects a signed-in visitor away from the sign-in page.
const defaultLoadExceptions = new Set(["/login/+page.server.ts"]);
const routeGroups = new Set(["app", "public"]);
const loadFiles = new Set([
  "+page.ts",
  "+page.js",
  "+page.server.ts",
  "+page.server.js",
  "+layout.ts",
  "+layout.js",
  "+layout.server.ts",
  "+layout.server.js",
]);

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

interface Route {
  id: string;
  group: string | null;
  path: string;
}

function routeFromDirectory(root: string, directory: string): Route {
  const relativeDirectory = relative(root, directory);
  const segments = relativeDirectory === "" ? [] : relativeDirectory.split(sep);
  const groupSegment = segments.find((segment) => /^\([^)]+\)$/u.test(segment));
  const urlSegments = segments.filter((segment) => !/^\([^)]+\)$/u.test(segment));
  return {
    id: `/${segments.join("/")}`,
    group: groupSegment?.slice(1, -1) ?? null,
    path: urlSegments.length === 0 ? "/" : `/${urlSegments.join("/")}`,
  };
}

function nativeWebOnlyPrefix(nativeServer: string): string | null {
  if (!existsSync(nativeServer)) {
    return null;
  }
  return (
    readFileSync(nativeServer, "utf8").match(/WEB_ONLY_ROUTE_PREFIX = "([^"]+)"/u)?.[1] ?? null
  );
}

/** The `runWorkerFirst` patterns of the Web Worker's config. */
function workerFirstPatterns(workerConfig: string): string[] {
  const list = readFileSync(workerConfig, "utf8").match(/runWorkerFirst:\s*\[([^\]]*)\]/u)?.[1];
  return [...(list ?? "").matchAll(/"([^"]+)"/gu)].map((match) => match[1] ?? "");
}

/** Whether a Static Assets `runWorkerFirst` pattern (`*` matches anything) covers a path. */
function coveredBy(pattern: string, path: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "u").test(path);
}

export interface RouteContractOptions {
  routesRoot?: string;
  nativeServer?: string;
  /** `runWorkerFirst` patterns; read from apps/web/cloudflare.config.ts by default. */
  workerFirst?: readonly string[];
  /** Whether the app defines remote functions; found in apps/web/src by default. */
  remoteFunctions?: boolean;
  webOnlyRoutes?: ReadonlyMap<string, string>;
  loadExceptions?: ReadonlySet<string>;
}

export function verifyRouteContracts({
  routesRoot = defaultRoutesRoot,
  nativeServer = defaultNativeServer,
  webOnlyRoutes = defaultWebOnlyRoutes,
  loadExceptions = defaultLoadExceptions,
  workerFirst = workerFirstPatterns(defaultWorkerConfig),
  remoteFunctions = walk(defaultSourceRoot).some((file) => /\.remote\.[jt]s$/u.test(file)),
}: RouteContractOptions = {}): { shared: number; webOnly: number } {
  const errors: string[] = [];
  const files = walk(routesRoot);
  const routes = new Map<string, Route>();

  for (const pageFile of files.filter((file) => basename(file) === "+page.svelte")) {
    const route = routeFromDirectory(routesRoot, dirname(pageFile));
    if (route.group === null || !routeGroups.has(route.group)) {
      errors.push(
        `Route ${route.path} must live in an (app) or (public) route group: ${relative(repositoryRoot, pageFile)}`,
      );
    }
    const previous = routes.get(route.path);
    if (previous) {
      errors.push(`Route ${route.path} is defined more than once: ${previous.id}, ${route.id}`);
    } else {
      routes.set(route.path, route);
    }
  }

  for (const file of files.filter((candidate) => loadFiles.has(basename(candidate)))) {
    const route = routeFromDirectory(routesRoot, dirname(file));
    const key = `${route.path === "/" ? "" : route.path}/${basename(file)}`;
    if (!loadExceptions.has(key)) {
      errors.push(
        `${relative(repositoryRoot, file)} defines a load function; read data through a remote function instead`,
      );
    }
  }
  for (const key of loadExceptions) {
    if (!files.some((file) => file.split(sep).join("/").endsWith(key))) {
      errors.push(`Load exception is stale: ${key}`);
    }
  }

  const prefix = nativeWebOnlyPrefix(nativeServer);
  if (!prefix) {
    errors.push(`The native platform does not declare WEB_ONLY_ROUTE_PREFIX: ${nativeServer}`);
  }
  for (const [path, expectedGroup] of webOnlyRoutes) {
    const route = routes.get(path);
    if (!route) {
      errors.push(`Web-only route exception is stale: ${path}`);
    } else if (route.group !== expectedGroup) {
      errors.push(`Web-only route ${path} must remain in the (${expectedGroup}) group`);
    } else if (prefix && !route.id.startsWith(prefix)) {
      errors.push(`Web-only route ${path} is not refused by the native platform (${prefix})`);
    }
  }
  if (prefix) {
    for (const route of routes.values()) {
      if (route.id.startsWith(prefix) && !webOnlyRoutes.has(route.path)) {
        errors.push(
          `Route ${route.path} is refused by the native platform but not declared Web-only`,
        );
      }
    }
  }

  for (const route of routes.values()) {
    // A dynamic segment stands for any value, such as `/albums/x`.
    const sample = route.path.replaceAll(/\[[^\]]+\]/gu, "x");
    if (!workerFirst.some((pattern) => coveredBy(pattern, sample))) {
      errors.push(`Route ${route.path} is not in runWorkerFirst, so Static Assets would 404 it`);
    }
  }

  if (remoteFunctions && !workerFirst.some((pattern) => coveredBy(pattern, remoteFunctionPath))) {
    errors.push(
      "Remote functions are not in runWorkerFirst, so client-side navigation cannot load data",
    );
  }

  if (errors.length > 0) {
    throw new Error(`Route contract verification failed:\n- ${errors.join("\n- ")}`);
  }
  return { shared: routes.size - webOnlyRoutes.size, webOnly: webOnlyRoutes.size };
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  const result = verifyRouteContracts();
  console.info(
    `Verified route contracts: ${String(result.shared)} shared, ${String(result.webOnly)} Web-only.`,
  );
}
