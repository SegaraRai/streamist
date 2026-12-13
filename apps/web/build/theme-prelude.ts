import { createHash } from "node:crypto";
import { resolve } from "node:path";

import { build as viteBuild, type Plugin } from "vite";

const virtualModuleId = "virtual:streamist-theme-prelude";
const resolvedVirtualModuleId = `\0${virtualModuleId}`;
const entry = resolve(import.meta.dirname, "../src/entrypoints/theme-prelude.ts");
const panelSizeEntry = resolve(import.meta.dirname, "../src/lib/shell/panel-size.ts");
const themeColorsEntry = resolve(import.meta.dirname, "../src/lib/theme/theme-colors.ts");
const themeConstantsEntry = resolve(import.meta.dirname, "../src/lib/theme/theme-constants.ts");

type Prelude = { code: string; hash: string };

async function bundlePrelude(): Promise<Prelude> {
  const result = await viteBuild({
    configFile: false,
    root: resolve(import.meta.dirname, ".."),
    build: {
      lib: {
        entry,
        fileName: "streamist-theme-prelude",
        formats: ["iife"],
        name: "StreamistThemePrelude",
      },
      minify: "oxc",
      target: "es2020",
      write: false,
    },
  });
  const output = Array.isArray(result)
    ? result[0]?.output
    : "output" in result
      ? result.output
      : undefined;
  const code = output?.find((item) => item.type === "chunk")?.code;
  if (!code) {
    throw new Error(`Failed to bundle ${entry}`);
  }
  return {
    code,
    hash: `sha256-${createHash("sha256").update(code).digest("base64")}`,
  };
}

export function streamistThemePrelude(): Plugin {
  let prelude: Prelude | null = null;

  const refresh = async (): Promise<Prelude> => {
    prelude = await bundlePrelude();
    return prelude;
  };

  return {
    name: "streamist-theme-prelude",
    async buildStart() {
      await refresh();
    },
    async handleHotUpdate({ file, server }) {
      if (
        file !== entry &&
        file !== panelSizeEntry &&
        file !== themeColorsEntry &&
        file !== themeConstantsEntry
      ) {
        return undefined;
      }
      await refresh();
      const module = server.moduleGraph.getModuleById(resolvedVirtualModuleId);
      if (module) {
        server.moduleGraph.invalidateModule(module);
      }
      server.ws.send({ type: "full-reload" });
      return undefined;
    },
    load(id) {
      if (id !== resolvedVirtualModuleId) {
        return undefined;
      }
      if (!prelude) {
        throw new Error("Theme prelude was not bundled before it was loaded");
      }
      return `export const themePrelude = ${JSON.stringify(prelude.code)};\nexport const themePreludeHash = ${JSON.stringify(prelude.hash)};`;
    },
    resolveId(id) {
      return id === virtualModuleId ? resolvedVirtualModuleId : undefined;
    },
  };
}
