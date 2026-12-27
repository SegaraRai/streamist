import babelExtractor from "@lingui/cli/api/extractors/babel";
import { defineConfig } from "lingui-for-svelte/config";

import { NATIVE_WORDS, languages } from "./lingui.config.ts";

// Separate catalog for strings displayed directly by the native app host. Compiled into JSON
// files embedded in the native binary so web pages do not bundle them.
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
