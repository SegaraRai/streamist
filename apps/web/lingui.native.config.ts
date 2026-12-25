import babelExtractor from "@lingui/cli/api/extractors/babel";
import { defineConfig } from "lingui-for-svelte/config";

import { NATIVE_WORDS, languages } from "./lingui.config.ts";

// The catalog of what the host of the native apps shows by itself. It is compiled apart from the
// others, into the JSON files that the host embeds, so that the pages do not carry it.
export default defineConfig({
  ...languages,
  compileNamespace: "json",
  catalogs: [
    {
      path: "src/lib/i18n/locales/native/{locale}",
      include: [NATIVE_WORDS],
    },
  ],
  extractors: [babelExtractor],
});
