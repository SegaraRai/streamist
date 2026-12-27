import babelExtractor from "@lingui/cli/api/extractors/babel";
import { DEFAULT_LOCALE, LOCALES } from "@streamist/core/locale";
import { defineConfig } from "lingui-for-svelte/config";
import { svelteExtractor } from "lingui-for-svelte/extractor";

/** Source file for native-host UI strings outside web pages; see `lingui.native.config.ts`. */
export const NATIVE_WORDS = "src/lib/i18n/native-words.ts";

export const languages = {
  locales: [...LOCALES],
  sourceLocale: "en",
  fallbackLocales: {
    default: DEFAULT_LOCALE,
  },
};

const sharedExcludes = ["src/lib/i18n/locales/**", "src/fixtures/**", "**/*.test.ts", NATIVE_WORDS];

const domainIncludes = {
  library: [
    "src/lib/library",
    "src/lib/tags",
    "src/lib/images",
    "src/lib/trash",
    "src/routes/(app)/albums",
    "src/routes/(app)/artists",
    "src/routes/(app)/playlists",
    "src/routes/(app)/tracks",
    "src/routes/(app)/search",
    "src/routes/(app)/trash",
  ],
  settings: [
    "src/lib/settings",
    "src/lib/profiles",
    "src/lib/instance",
    "src/routes/(app)/settings",
    "src/routes/(app)/profiles",
    "src/routes/(app)/instance",
  ],
  auth: ["src/lib/agents", "src/lib/oauth", "src/routes/(public)"],
  upload: ["src/lib/upload", "src/routes/(app)/upload"],
  playback: ["src/lib/playback", "src/routes/(app)/history", "src/routes/(app)/now-playing"],
};

export default defineConfig({
  ...languages,
  compileNamespace: "ts",
  catalogsMergePath: "src/lib/i18n/locales/{locale}",
  catalogs: [
    ...Object.entries(domainIncludes).map(([domain, include]) => ({
      path: `src/lib/i18n/locales/${domain}/{locale}`,
      include,
      exclude: sharedExcludes,
    })),
    {
      path: "src/lib/i18n/locales/core/{locale}",
      include: ["src"],
      exclude: [...sharedExcludes, ...Object.values(domainIncludes).flat()],
    },
  ],
  extractors: [svelteExtractor, babelExtractor],
});
