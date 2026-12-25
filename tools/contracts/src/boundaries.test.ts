import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vite-plus/test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ignoredDirectories = new Set([
  ".alchemy",
  ".git",
  ".svelte-kit",
  ".wrangler",
  "coverage",
  "dist",
  "node_modules",
  "target",
]);

function filesBelow(directory: string, accept: (name: string) => boolean): string[] {
  const result: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name)) {
          visit(join(current, entry.name));
        }
      } else if (entry.isFile() && accept(entry.name)) {
        result.push(join(current, entry.name));
      }
    }
  };
  visit(join(root, directory));
  return result;
}

function sourceFiles(directory: string): string[] {
  return filesBelow(directory, (name) => /\.(?:svelte|ts)$/u.test(name));
}

function violations(directory: string, forbidden: RegExp): string[] {
  return sourceFiles(directory).flatMap((path) =>
    forbidden.test(readFileSync(path, "utf8")) ? [relative(root, path).replaceAll("\\", "/")] : [],
  );
}

/** What each file of a directory imports or exports again from it, types included. */
function importGraph(directory: string): Map<string, Set<string>> {
  const base = join(root, directory);
  const name = (path: string) => relative(base, path).replaceAll("\\", "/");
  return new Map(
    sourceFiles(directory)
      .filter((path) => !path.endsWith(".test.ts"))
      .map((path) => [
        name(path),
        new Set(
          Array.from(
            readFileSync(path, "utf8").matchAll(/\bfrom\s*["'](\.[^"']+)["']/gu),
            ([, target]) => name(resolve(dirname(path), target!)),
          ),
        ),
      ]),
  );
}

/** The first way found from a node back to itself, or null. */
function cycle(graph: ReadonlyMap<string, ReadonlySet<string>>): string[] | null {
  const done = new Set<string>();
  const visit = (node: string, path: readonly string[]): string[] | null => {
    if (path.includes(node)) {
      return [...path.slice(path.indexOf(node)), node];
    }
    if (done.has(node)) {
      return null;
    }
    for (const next of graph.get(node) ?? []) {
      const found = visit(next, [...path, node]);
      if (found) {
        return found;
      }
    }
    done.add(node);
    return null;
  };
  for (const node of graph.keys()) {
    const found = visit(node, []);
    if (found) {
      return found;
    }
  }
  return null;
}

describe("architecture boundaries", () => {
  it("lets the files and the domains of the shared core depend on each other one way only", () => {
    const files = importGraph("packages/core/src");
    // Only the package's entry point stands above the domains.
    files.delete("index.ts");
    expect(files.size).toBeGreaterThan(0);
    expect(cycle(files)).toBeNull();

    const domainOf = (file: string) => (file.includes("/") ? file.split("/")[0]! : "(shared)");
    const domains = new Map<string, Set<string>>();
    for (const [file, targets] of files) {
      const domain = domainOf(file);
      const uses = domains.get(domain) ?? new Set();
      for (const target of targets) {
        if (domainOf(target) !== domain) {
          uses.add(domainOf(target));
        }
      }
      domains.set(domain, uses);
    }
    expect(cycle(domains)).toBeNull();
  });

  it("keeps the shared core independent from applications and runtimes", () => {
    expect(
      violations(
        "packages/core",
        /(?:from|import\s*\()\s*["'](?:\$app|apps\/|cloudflare:|dexie|hono|svelte)/u,
      ),
    ).toEqual([]);
  });

  it("keeps the packages independent from pages, their framework and their words", () => {
    expect(
      violations(
        "packages",
        /(?:from|import\s*\()\s*["'](?:\$app|#|[^"']*apps\/|@lingui|dexie|svelte)/u,
      ),
    ).toEqual([]);
  });

  it("keeps the web application independent from API and infrastructure internals", () => {
    expect(
      violations(
        "apps/web/src",
        /(?:from|import\s*\()\s*["'](?:\.{1,2}\/[^"']*apps\/api|cloudflare:|alchemy\/|@cloudflare\/containers)/u,
      ),
      // adapter-cloudflare hands the Worker's bindings only to `cloudflare:workers`; the Web
      // platform's server module is the one place that reads them.
    ).toEqual(["apps/web/src/platform/web/server.ts"]);
  });

  it("keeps the API independent from web implementation details", () => {
    expect(
      violations("apps/api/src", /(?:from|import\s*\()\s*["'](?:.*apps\/web|\$app\/)/u),
    ).toEqual([]);
  });

  it("keeps production web sources isolated from fixture internals", () => {
    const offenders = sourceFiles("apps/web/src")
      .map((path) => relative(root, path).replaceAll("\\", "/"))
      .filter((path) => !path.startsWith("apps/web/src/fixtures/") && !path.endsWith(".test.ts"))
      .filter((path) =>
        /(?:from|import\s*\()\s*["'][^"']*\/fixtures\//u.test(
          readFileSync(join(root, path), "utf8"),
        ),
      );
    expect(offenders).toEqual([]);
  });

  it("does not allow package scripts to create a second task graph", () => {
    // Git lists the repository's own manifests, not those of build outputs or worktrees, whose
    // directories a walk would also read and so make every build change this test's inputs.
    const packages = execFileSync(
      "git",
      [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "package.json",
        "**/package.json",
      ],
      { cwd: root, encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean)
      .map((path) => join(root, path));
    const offenders = packages.flatMap((path) => {
      const manifest = JSON.parse(readFileSync(path, "utf8")) as { scripts?: unknown };
      return manifest.scripts === undefined ? [] : [relative(root, path).replaceAll("\\", "/")];
    });
    expect(offenders).toEqual([]);
  });
});
