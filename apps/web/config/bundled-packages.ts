import type { Plugin } from "vite-plus";

import bundled from "./bundled-packages.json" with { type: "json" };

/**
 * Fails the build when it contains an npm package that bundled-packages.json does not list. The
 * licenses the app shows are written from that list (tools/release/src/bin/licenses.ts).
 */
export function checkBundledPackages(): Plugin {
  const listed = new Set([...bundled.code, ...bundled.native]);
  return {
    name: "streamist:bundled-packages",
    apply: "build",
    generateBundle(_options, bundle) {
      const missing = new Set<string>();
      for (const output of Object.values(bundle)) {
        for (const [id, { renderedLength }] of Object.entries(
          output.type === "chunk" ? output.modules : {},
        )) {
          const name = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/u.exec(
            id.replaceAll("\\", "/"),
          )?.[1];
          if (name && renderedLength > 0 && !listed.has(name)) {
            missing.add(name);
          }
        }
      }
      if (missing.size > 0) {
        this.error(
          `Add ${[...missing].join(", ")} to apps/web/config/bundled-packages.json and run \`vp run @streamist/tool-release#licenses write\``,
        );
      }
    },
  };
}
